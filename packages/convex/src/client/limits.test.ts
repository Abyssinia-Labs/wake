/// <reference types="vite/client" />
// Guessing at pair, watch and forget (review S1): anyone on the internet
// can reach them, so tries are limited per address and in all.
import type { FunctionReference } from "convex/server";
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "../component/_generated/api.js";
import type { ComponentApi } from "../component/_generated/component.js";
import { hashSecret } from "../component/keys.js";
import schema from "../component/schema.js";
import { handleForget, handlePair, handleWatch, trustHeader } from "./routes.js";

const modules = import.meta.glob(["../component/**/*.ts", "!../component/**/*.test.ts"]);
const component = api as unknown as ComponentApi;
// The host says which header its proxy writes; here, X-Forwarded-For.
const o = { app: "example", clientIp: trustHeader("x-forwarded-for") };

function harness() {
  const t = convexTest(schema, modules);
  const ctx = {
    runMutation: (ref: FunctionReference<"mutation">, args: Record<string, unknown>) =>
      t.mutation(ref, args),
  } as unknown as Parameters<typeof handlePair>[0];
  return { t, ctx };
}

const from = (ip: string) => ({ "x-forwarded-for": `10.9.9.9, ${ip}` });
const request = (path: string, body: unknown, headers: Record<string, string>) =>
  new Request(`https://h/wake/v1/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
const guess = (ip: string, code = "ZZZZ-ZZZZ") =>
  request("pair", { code, machine: { name: "m", platform: "darwin" } }, from(ip));

afterEach(() => {
  vi.useRealTimers();
});

describe("pair", () => {
  test("ten tries a minute from one address, then 429 with Retry-After; others still try", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 3, 12, 0, 0));
    const { ctx } = harness();
    for (let i = 0; i < 10; i++) {
      expect((await handlePair(ctx, guess("1.1.1.1"), component, o)).status).toBe(400);
    }
    const refused = await handlePair(ctx, guess("1.1.1.1"), component, o);
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("60");
    expect(await refused.json()).toMatchObject({ error: "rate_limited" });
    expect((await handlePair(ctx, guess("2.2.2.2"), component, o)).status).toBe(400);
    vi.setSystemTime(Date.UTC(2026, 11, 3, 12, 1, 0));
    expect((await handlePair(ctx, guess("1.1.1.1"), component, o)).status).toBe(400);
  });

  test("thirty wrong codes in an hour lock the address out until the hour is out", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 3, 12, 0, 0));
    const { t, ctx } = harness();
    for (let i = 0; i < 30; i++) {
      vi.setSystemTime(Date.UTC(2026, 11, 3, 12, Math.floor(i / 10), 0));
      expect((await handlePair(ctx, guess("1.1.1.1"), component, o)).status).toBe(400);
    }
    vi.setSystemTime(Date.UTC(2026, 11, 3, 12, 30, 0));
    // Even the right code: a locked address learns nothing.
    await t.mutation(api.places.storeCode, {
      agent: "a",
      agentName: "Claude",
      owner: "o",
      codeHash: await hashSecret("AAAA-BBBB"),
      expiresAt: Date.now() + 600_000,
    });
    const locked = await handlePair(ctx, guess("1.1.1.1", "AAAA-BBBB"), component, o);
    expect(locked.status).toBe(429);
    expect(locked.headers.get("retry-after")).toBe("1800");
    expect((await handlePair(ctx, guess("2.2.2.2", "AAAA-BBBB"), component, o)).status).toBe(200);
  });

  test("a flood from everywhere never shuts pairing for a real code", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 3, 12, 0, 0));
    const { t, ctx } = harness();
    for (let i = 0; i < 650; i++) {
      const ip = `10.${Math.floor(i / 250)}.${i % 250}.1`;
      expect((await handlePair(ctx, guess(ip), component, o)).status).toBe(400);
    }
    await t.mutation(api.places.storeCode, {
      agent: "a",
      agentName: "Claude",
      owner: "o",
      codeHash: await hashSecret("AAAA-BBBB"),
      expiresAt: Date.now() + 600_000,
    });
    expect((await handlePair(ctx, guess("192.0.2.9", "AAAA-BBBB"), component, o)).status).toBe(200);
  });

  test("tries from many addresses leave one cleanup job, not one each", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 3, 12, 0, 0));
    const { t, ctx } = harness();
    for (let i = 0; i < 30; i++) {
      expect((await handlePair(ctx, guess(`10.0.0.${i}`), component, o)).status).toBe(400);
    }
    const jobs = await t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).filter(
        (job) => job.name.includes("limits") && job.state.kind === "pending",
      ),
    );
    expect(jobs).toHaveLength(1);
    // Two hours on, the windows are gone, and so is the job.
    vi.advanceTimersByTime(2 * 3_600_000);
    await t.finishInProgressScheduledFunctions();
    expect(await t.run(async (ctx) => await ctx.db.query("limits").take(5))).toEqual([]);
  });

  test("a cleanup job that died is replaced by the next new window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 3, 12, 0, 0));
    const { t, ctx } = harness();
    const sweeps = () =>
      t.run(async (ctx) =>
        (await ctx.db.system.query("_scheduled_functions").collect()).filter(
          (job) => job.name.includes("limits") && job.state.kind === "pending",
        ),
      );
    expect((await handlePair(ctx, guess("10.0.0.1"), component, o)).status).toBe(400);
    // The job dies, as a throw or a cancel would leave it.
    await t.run(async (ctx) => {
      for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
        if (job.name.includes("limits")) await ctx.scheduler.cancel(job._id);
      }
    });
    expect(await sweeps()).toEqual([]);
    vi.advanceTimersByTime(2 * 60_000);
    expect((await handlePair(ctx, guess("10.0.0.2"), component, o)).status).toBe(400);
    expect(await sweeps()).toHaveLength(1);
  });

  test("trustHeader reads the entry its proxies' count names, from the end", () => {
    const req = new Request("https://h/", {
      headers: { "x-forwarded-for": "6.6.6.6, 1.2.3.4, 10.0.0.1" },
    });
    expect(trustHeader("x-forwarded-for")(req)).toBe("10.0.0.1");
    expect(trustHeader("x-forwarded-for", { hops: 2 })(req)).toBe("1.2.3.4");
    expect(trustHeader("x-forwarded-for", { hops: 4 })(req)).toBeNull();
  });

  test("one attacker can't shut pairing for everyone: no lockout for all", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 3, 12, 0, 0));
    const { t, ctx } = harness();
    for (let i = 0; i < 100; i++) {
      const ip = `198.18.${Math.floor(i / 3)}.${i % 3}`;
      expect((await handlePair(ctx, guess(ip), component, o)).status).toBe(400);
    }
    await t.mutation(api.places.storeCode, {
      agent: "a",
      agentName: "Claude",
      owner: "o",
      codeHash: await hashSecret("AAAA-BBBB"),
      expiresAt: Date.now() + 600_000,
    });
    expect((await handlePair(ctx, guess("192.0.2.200", "AAAA-BBBB"), component, o)).status).toBe(
      200,
    );
  });

  test("without a trusted header nothing is counted, so a forged one changes nothing", async () => {
    const { ctx } = harness();
    const untrusted = { app: "example", limits: { pair: { perIp: 1, failuresPerIp: 1 } } };
    for (let i = 0; i < 5; i++) {
      expect((await handlePair(ctx, guess("1.1.1.1"), component, untrusted)).status).toBe(400);
    }
  });

  test("an IPv6 address counts by its /64", async () => {
    const { ctx } = harness();
    const one = { ...o, limits: { pair: { perIp: 1 } } };
    expect((await handlePair(ctx, guess("2001:db8:1:2::1"), component, one)).status).toBe(400);
    expect((await handlePair(ctx, guess("2001:db8:1:2:ffff::9"), component, one)).status).toBe(429);
    expect((await handlePair(ctx, guess("2001:db8:1:3::1"), component, one)).status).toBe(400);
  });

  test("a body of the wrong shape is refused before anything is counted", async () => {
    const { ctx } = harness();
    for (let i = 0; i < 20; i++) {
      const res = await handlePair(ctx, request("pair", {}, from("1.1.1.1")), component, o);
      expect(res.status).toBe(400);
    }
    expect((await handlePair(ctx, guess("1.1.1.1"), component, o)).status).toBe(400);
  });

  test("limits: false turns them off", async () => {
    const { ctx } = harness();
    for (let i = 0; i < 12; i++) {
      const res = await handlePair(ctx, guess("1.1.1.1"), component, { ...o, limits: false });
      expect(res.status).toBe(400);
    }
  });
});

describe("watch and forget", () => {
  test("are limited as pair is", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 3, 12, 0, 0));
    const { ctx } = harness();
    const watch = () =>
      handleWatch(
        ctx,
        request(
          "watch",
          { code: "ZZZZ-ZZZZ", device: { name: "d", platform: "web" } },
          from("1.1.1.1"),
        ),
        component,
        o,
      );
    for (let i = 0; i < 10; i++) expect((await watch()).status).toBe(400);
    expect((await watch()).status).toBe(429);
    const forget = () =>
      handleForget(
        ctx,
        new Request("https://h/wake/v1/forget", {
          method: "POST",
          headers: { authorization: `Bearer ${"x".repeat(40)}`, ...from("1.1.1.1") },
        }),
        component,
        o,
      );
    for (let i = 0; i < 30; i++) expect((await forget()).status).toBe(401);
    expect((await forget()).status).toBe(429);
  });
});

describe("live codes", () => {
  test("an agent holds three live pair codes at most: a fourth spends the oldest", async () => {
    const { t } = harness();
    for (const code of ["AAAA-AAAA", "BBBB-BBBB", "CCCC-CCCC", "DDDD-DDDD"]) {
      await t.mutation(api.places.storeCode, {
        agent: "a",
        agentName: "Claude",
        owner: "o",
        codeHash: await hashSecret(code),
        expiresAt: Date.now() + 600_000,
      });
    }
    const pair = async (code: string) =>
      await t.mutation(api.places.pair, {
        codeHash: await hashSecret(code),
        keyHash: await hashSecret(`key-${code}`),
        machine: "m",
        platform: "darwin",
      });
    expect(await pair("AAAA-AAAA")).toEqual({ refused: "code_invalid" });
    expect(await pair("DDDD-DDDD")).toMatchObject({ agent: "a" });
  });
});
