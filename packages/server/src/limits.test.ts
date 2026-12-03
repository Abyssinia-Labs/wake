// What anyone on the internet can spend: guesses at pair and watch codes,
// and forgets, are counted per address and in all, and wrong guesses lock
// an address out for the hour. On Postgres and on SQLite.
import { describe, expect, test } from "bun:test";
import { wakeHandler } from "./handler";
import { trustHeader } from "./http";
import type { LimitsOption } from "./limits";
import { STORES, type StoreKind, testWake } from "./test-db";

const BASE = "https://api.acme.dev/api";
const owner = { agent: "agent-1", agentName: "Claude", owner: "ada" };

async function setup(kind: StoreKind, limits?: LimitsOption, trusted = true) {
  const { wake, advance } = await testWake(kind, limits === undefined ? {} : { limits });
  // The host says which header its proxy writes; here, x-forwarded-for.
  const handle = wakeHandler(wake, trusted ? { clientIp: trustHeader("x-forwarded-for") } : {});
  const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await handle(
      new Request(`${BASE}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      }),
    );
    if (!res) throw new Error(`no route for ${path}`);
    return res;
  };
  const guess = (ip: string, code = "ZZZZ-ZZZZ") =>
    post(
      "/wake/v1/pair",
      { code, machine: { name: "m", platform: "darwin" } },
      { "x-forwarded-for": ip },
    );
  return { wake, advance, post, guess };
}

const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;

for (const kind of STORES) {
  describe(kind, () => {
    test("guesses at a pair code: ten a minute an address, then thirty wrong an hour locks it", async () => {
      const { advance, guess } = await setup(kind);
      for (let i = 0; i < 10; i++) expect((await guess("203.0.113.7")).status).toBe(400);
      const limited = await guess("203.0.113.7");
      expect(limited.status).toBe(429);
      expect(await errorOf(limited)).toBe("rate_limited");
      expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(Number(limited.headers.get("retry-after"))).toBeLessThanOrEqual(60);
      // Another address is its own count.
      expect((await guess("198.51.100.2")).status).toBe(400);
      for (let minute = 0; minute < 2; minute++) {
        advance(60_000);
        for (let i = 0; i < 10; i++) expect((await guess("203.0.113.7")).status).toBe(400);
      }
      advance(60_000);
      // Thirty wrong this hour: locked until the hour is out, whatever the minute.
      const locked = await guess("203.0.113.7");
      expect(locked.status).toBe(429);
      expect(((await locked.json()) as { message: string }).message).toContain("within the hour");
      expect(Number(locked.headers.get("retry-after"))).toBeGreaterThan(60);
    });

    test("a flood from everywhere never shuts pairing for a real code", async () => {
      const { wake, guess } = await setup(kind);
      for (let i = 0; i < 650; i++) {
        expect((await guess(`10.${Math.floor(i / 250)}.${i % 250}.1`)).status).toBe(400);
      }
      const { code } = await wake.issueCode(owner);
      expect((await guess("192.0.2.9", code)).status).toBe(200);
    });

    test("a refused address spends no code", async () => {
      const { wake, guess } = await setup(kind, { pair: { perIp: 1 } });
      expect((await guess("192.0.2.1")).status).toBe(400);
      const { code } = await wake.issueCode(owner);
      expect((await guess("192.0.2.1", code)).status).toBe(429);
      expect((await guess("192.0.2.2", code)).status).toBe(200);
    });

    test("trustHeader reads the entry its proxies' count names, from the end", () => {
      const req = new Request(BASE, {
        headers: { "x-forwarded-for": "6.6.6.6, 1.2.3.4, 10.0.0.1" },
      });
      expect(trustHeader("x-forwarded-for")(req)).toBe("10.0.0.1");
      expect(trustHeader("x-forwarded-for", { hops: 2 })(req)).toBe("1.2.3.4");
      expect(trustHeader("x-forwarded-for", { hops: 4 })(req)).toBeNull();
    });

    test("a body of the wrong shape is refused before anything is counted", async () => {
      const { post, guess } = await setup(kind);
      for (let i = 0; i < 20; i++) {
        const res = await post("/wake/v1/pair", {}, { "x-forwarded-for": "203.0.113.9" });
        expect(res.status).toBe(400);
      }
      expect(await errorOf(await guess("203.0.113.9"))).toBe("code_invalid");
    });

    test("watch and forget are limited as pair is", async () => {
      const { post } = await setup(kind, { watch: { perIp: 2 }, forget: { perIp: 2 } });
      const device = { name: "Ada's iPhone", platform: "ios" };
      const ip = { "x-forwarded-for": "203.0.113.10" };
      for (let i = 0; i < 2; i++) {
        expect((await post("/wake/v1/watch", { code: "ZZZZ-ZZZZ", device }, ip)).status).toBe(400);
      }
      expect((await post("/wake/v1/watch", { code: "ZZZZ-ZZZZ", device }, ip)).status).toBe(429);
      const forget = { ...ip, authorization: `Bearer wk_${"0".repeat(64)}` };
      for (let i = 0; i < 2; i++)
        expect((await post("/wake/v1/forget", {}, forget)).status).toBe(401);
      const refused = await post("/wake/v1/forget", {}, forget);
      expect(refused.status).toBe(429);
      expect(refused.headers.get("access-control-allow-origin")).toBe("*");
    });

    test("the address is the last x-forwarded-for entry, which the nearest proxy wrote", async () => {
      const { guess } = await setup(kind, { pair: { perIp: 1 } });
      expect((await guess("10.0.0.1, 203.0.113.20")).status).toBe(400);
      // A forged first entry is not a new address.
      expect((await guess("10.0.0.2, 203.0.113.20")).status).toBe(429);
    });

    test("one attacker can't shut pairing for everyone: no lockout for all", async () => {
      const { wake, guess } = await setup(kind);
      for (let i = 0; i < 100; i++) {
        expect((await guess(`198.18.${Math.floor(i / 3)}.${i % 3}`)).status).toBe(400);
      }
      const { code } = await wake.issueCode(owner);
      expect((await guess("192.0.2.200", code)).status).toBe(200);
    });

    test("without a trusted header nothing is counted, so a forged one changes nothing", async () => {
      const { guess } = await setup(kind, { pair: { perIp: 1, failuresPerIp: 1 } }, false);
      for (let i = 0; i < 5; i++) expect((await guess("192.0.2.1")).status).toBe(400);
    });

    test("an IPv6 address counts by its /64", async () => {
      const { guess } = await setup(kind, { pair: { perIp: 1 } });
      expect((await guess("2001:db8:1:2::1")).status).toBe(400);
      expect((await guess("2001:db8:1:2:ffff::9")).status).toBe(429);
      expect((await guess("2001:db8:1:3::1")).status).toBe(400);
    });

    test("tries at once are counted before they are judged, so none slip past the limit", async () => {
      const { guess } = await setup(kind, { pair: { perIp: 3 } });
      const answers = await Promise.all(Array.from({ length: 10 }, () => guess("203.0.113.30")));
      const statuses = answers.map((res) => res.status).sort();
      expect(statuses.filter((one) => one === 400)).toHaveLength(3);
      expect(statuses.filter((one) => one === 429)).toHaveLength(7);
    });

    test("a revoked agent's code was real: its 403 isn't a wrong try", async () => {
      const { wake, guess } = await setup(kind, { pair: { failuresPerIp: 1 } });
      await wake.revokeAgent("agent-1");
      const { code } = await wake.issueCode(owner);
      expect((await guess("203.0.113.40", code)).status).toBe(403);
      expect((await guess("203.0.113.40")).status).toBe(400);
      expect((await guess("203.0.113.40")).status).toBe(429);
    });

    test("an agent holds three live pair codes at most: a fourth spends the oldest", async () => {
      const { wake, advance } = await testWake(kind);
      const codes = [];
      for (let i = 0; i < 4; i++) {
        codes.push((await wake.issueCode(owner)).code);
        advance(1000);
      }
      const machine = { name: "m", platform: "darwin" };
      await expect(wake.pair({ code: codes[0] ?? "", machine })).rejects.toThrow("CODE_INVALID");
      for (const code of codes.slice(1)) {
        expect((await wake.pair({ code, machine })).agent.id).toBe("agent-1");
      }
      const watch = [];
      for (let i = 0; i < 4; i++) {
        watch.push((await wake.issueWatchCode(owner)).code);
        advance(1000);
      }
      const device = { name: "Ada's iPhone", platform: "ios" as const };
      await expect(wake.watch({ code: watch[0] ?? "", device })).rejects.toThrow("CODE_INVALID");
      expect((await wake.watch({ code: watch[3] ?? "", device })).agent.id).toBe("agent-1");
    });

    test("a code for an agent Wake couldn't pair with is never made", async () => {
      const { wake } = await testWake(kind);
      await expect(wake.issueCode({ ...owner, agentName: "C".repeat(65) })).rejects.toThrow(
        "INVALID_BODY",
      );
      await expect(wake.issueCode({ ...owner, agentName: "Claude‮" })).rejects.toThrow(
        "INVALID_BODY",
      );
      await expect(wake.issueWatchCode({ ...owner, agent: "agent 1" })).rejects.toThrow(
        "INVALID_BODY",
      );
    });
  });
}
