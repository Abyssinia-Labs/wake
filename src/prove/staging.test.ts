// Where Wake may look at a fix on staging: the owner's setting
// (staging.ts, commands/staging.ts), the token some addresses want
// (access.ts), and what a check does with both (look-for-check.ts).
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { nextIncidents } from "../commands/incidents";
import { stagingLines, withoutStaging, withStaging } from "../commands/staging";
import { type Config, changeConfig, defaults, loadConfig } from "../config";
import type { AnyProof, RequestProof } from "../contract-prove";
import { exec } from "../exec";
import { checkRules } from "../incident-rules";
import { checkAsked } from "../incident-run";
import type { KeyStore } from "../secrets";
import { app, check, fixed, live, newHome, paths, REPO, setUp, tearDown } from "../test-incident";
import { accessOf, forgetUnlisted, isAccessToken, keepAccess } from "./access";
import { type LookWork, lookAnswer } from "./look-for-check";
import { isOrigin, isStagingPath, readStaging, type StagingSetting } from "./staging";

beforeAll(setUp);
afterAll(tearDown);
beforeEach(newHome);

const DOMAIN = "app.example";
const one: StagingSetting = { repo: REPO, origin: "https://staging.example", commitAt: "/version" };
const other: StagingSetting = { ...one, origin: "https://b.staging.example" };
const bare: Config = { ...defaults(), repos: { [DOMAIN]: [REPO] } };
const incidents = nextIncidents(bare, "allow", DOMAIN, REPO);
const allowed = withStaging(incidents, DOMAIN, one);

test("an address is https and nothing but its name, and a path is what it says", () => {
  expect(isOrigin("https://staging.example:8443")).toBe(true);
  for (const bad of [
    ...["http://staging.example", "https://staging.example/", "https://staging.example/a"],
    ...["https://ada:pw@staging.example", "https://Staging.example", "staging.example", "", null],
  ]) {
    expect([bad, isOrigin(bad)]).toEqual([bad, false]);
  }
  for (const good of ["/", "/api/orders?limit=1&q=a%20b", "/a//b"]) {
    expect([good, isStagingPath(good)]).toEqual([good, true]);
  }
  for (const bad of [
    ...[
      "",
      "api",
      "//elsewhere.example/",
      "//staging.invalid/a",
      "/a?b=\\",
      "/\\elsewhere.example",
      "https://elsewhere.example/",
    ],
    ...[
      "/a/../b",
      "/a/%2e%2e/b",
      "/a#b",
      "/a b",
      "/a\r\nHost: x",
      "/\u00e4",
      `/${"a".repeat(200)}`,
    ],
  ]) {
    expect([bad, isStagingPath(bad)]).toEqual([bad, false]);
  }
});

describe("the owner's setting", () => {
  test("is off until said, and only where incidents may start runs", () => {
    expect(defaults().staging).toEqual({});
    expect(stagingLines(defaults()).join("\n")).toContain("Wake looks at no staging itself");
    expect(() => withStaging(bare, DOMAIN, one)).toThrow(`wakectl incidents allow ${REPO}`);
    expect(stagingLines(allowed).join("\n")).toContain("https://staging.example, its commit at");
  });

  test("has an address once, and goes one address at a time or whole", () => {
    const two = withStaging(allowed, DOMAIN, other);
    const moved = { ...one, commitAt: "/health" };
    expect(withStaging(two, DOMAIN, moved).staging).toEqual({ [DOMAIN]: [other, moved] });
    expect(withoutStaging(two, DOMAIN, REPO, one.origin).staging).toEqual({ [DOMAIN]: [other] });
    expect(withoutStaging(two, DOMAIN, REPO).staging).toEqual({});
    expect(withoutStaging(two, DOMAIN, "acme/other").staging).toEqual(two.staging);
  });

  test("goes with the consent for incidents, and what the file has wrong is left out", async () => {
    const was = process.env.WAKE_HOME;
    process.env.WAKE_HOME = join(paths.home, "own");
    try {
      changeConfig(() => allowed);
      expect((await loadConfig()).staging).toEqual({ [DOMAIN]: [one] });
      changeConfig((now) => nextIncidents(now, "remove", DOMAIN, REPO));
      expect((await loadConfig()).staging).toEqual({});
    } finally {
      if (was === undefined) delete process.env.WAKE_HOME;
      else process.env.WAKE_HOME = was;
    }
    const read = (v: unknown) =>
      readStaging(
        v,
        (d) => d,
        (v): v is string => v === REPO,
      );
    const bad = [
      { ...one, origin: "http://staging.example" },
      { ...one, commitAt: "https://elsewhere.example/" },
      { ...one, repo: "nope" },
      null,
    ];
    expect(read({ [DOMAIN]: [...bad, { ...one, access: "yes" }] })).toEqual({ [DOMAIN]: [one] });
    for (const v of [null, [], { [DOMAIN]: bad }]) expect(read(v)).toEqual({});
  });
});

test("a service token is kept for one address, never in the config, and goes with its listing", async () => {
  const kept = new Map<string, string>();
  const store: KeyStore = {
    get: async (name) => kept.get(name) ?? null,
    set: async (name, value) => void kept.set(name, value),
    delete: async (name) => void kept.delete(name),
  };
  const token = { id: "wake-client.access", secret: `plain${"words"}alone` };
  await keepAccess(one.origin, token, store);
  expect(await accessOf(one.origin, store)).toEqual(token);
  expect(await accessOf(other.origin, store)).toBeNull();
  for (const bad of ["", "short", "two words in it", "a-line\nX-Other: header"]) {
    expect(isAccessToken({ ...token, secret: bad })).toBe(false);
  }
  const secret = withStaging(incidents, DOMAIN, { ...one, access: true });
  expect(JSON.stringify(secret)).not.toContain(token.secret);
  await forgetUnlisted(secret, withStaging(secret, DOMAIN, other), store);
  expect(kept.size).toBe(1);
  // Taken back by whichever command, or listed again without one.
  await forgetUnlisted(secret, allowed, store);
  expect(kept.size).toBe(0);
});

type Work = LookWork["request"];

describe("a check", () => {
  const seen: RequestProof = {
    what: "request",
    name: "GET /api/orders",
    before: { commit: live, status: 500 },
    after: { commit: fixed, status: 200 },
  };
  const run = async (
    work: Work,
    config: Config = allowed,
    now: Config | (() => Config) = config,
    left = 45 * 60_000,
  ) => {
    const said: string[] = [];
    const sent: AnyProof[] = [];
    const request = { method: "GET", path: "/api/orders" } as const;
    const deps = {
      exec,
      herdrUp: async () => false,
      newId: () => "1",
      claude: async () => ({ ok: true }),
    };
    const options = {
      config,
      readConfig: async () => (typeof now === "function" ? now() : now),
      paths,
      deps,
      onStart: () => {},
      left: () => left,
      onEvent: (line: string) => said.push(line),
      prove: async (proof: AnyProof) => {
        sent.push(proof);
        return { taken: true } as const;
      },
    };
    await lookAnswer(check(fixed), app("codex"), { request, picture: null }, options, {
      request: work,
      picture: async () => ({ none: "it wasn't asked for" }),
    });
    return { said: said.join("\n"), sent };
  };

  test("is told of the request only where Wake may make one", () => {
    const o = { folder: "/c", servers: undefined, schema: "/s" };
    const rules = (config: Config) =>
      checkRules({ runName: "x" }, checkAsked(check(fixed), app("codex"), config, o));
    expect(rules(allowed)).toContain("request: the one request that would show on staging");
    expect(rules(incidents)).toContain("In the same object, request: null.");
    expect(rules(incidents)).not.toContain("GET or HEAD");
  });

  test("has what Wake saw sent to the app, and kept here", async () => {
    let asked: Parameters<Work>[0] | undefined;
    const { said, sent } = await run(async (o) => {
      asked = o;
      return { proof: seen };
    });
    expect(sent).toEqual([seen]);
    expect(said).toBe(
      "staging, GET /api/orders: 500 without the fix, 200 with it, sent to the app",
    );
    expect(asked).toMatchObject({ settings: [one], base: live, commit: fixed });
    // Of a run with more, five minutes.
    expect(asked?.left()).toBeLessThanOrEqual(5 * 60_000);
    expect(await Bun.file(join(paths.home, "proofs.json")).json()).toMatchObject([
      { app: DOMAIN, taken: true, proof: seen },
    ]);
  });

  test("leaves the check the time for its answer", async () => {
    let left = Number.NaN;
    const work: Work = async (o) => {
      left = o.left();
      return { none: "there was no time left for it" };
    };
    await run(work, allowed, allowed, 3 * 60_000);
    expect(left).toBeGreaterThan(50_000);
    expect(left).toBeLessThanOrEqual(60_000);
    left = Number.NaN;
    await run(work, allowed, allowed, 60_000);
    // Too little: it isn't begun.
    expect(left).toBeNaN();
  });

  test("ends with its time, whatever hangs", async () => {
    const work: Work = () => new Promise(() => {});
    const { said, sent } = await run(work, allowed, allowed, 2 * 60_000 + 200);
    expect(said).toBe("nothing from staging: there was no time left for it");
    expect(sent).toEqual([]);
  }, 10_000);

  test("asks its owner's settings again before each request, and before the proof is sent", async () => {
    let now = allowed;
    const answers: boolean[] = [];
    const work: Work = async (o) => {
      answers.push(await o.listed(one));
      now = withStaging(incidents, DOMAIN, { ...one, commitAt: "/elsewhere" });
      answers.push(await o.listed(one));
      return { proof: seen };
    };
    const { said, sent } = await run(work, allowed, () => now);
    expect(answers).toEqual([true, false]);
    expect(sent).toEqual([]);
    expect(said).toContain("its owner took it back meanwhile");
  });

  test("sends nothing without one, or where its owner took it back meanwhile", async () => {
    const none = await run(async () => ({ none: "it couldn't be reached" }));
    expect(none).toEqual({ said: "nothing from staging: it couldn't be reached", sent: [] });
    const broken = await run(async () => {
      throw new Error("no port");
    });
    expect(broken.said).toContain("looking at staging stopped: no port");
    const never: Work = async () => {
      throw new Error("nothing should be asked");
    };
    expect(await run(never, allowed, incidents)).toEqual({ said: "", sent: [] });
    // Listed still, and the repository's incidents no longer allowed.
    expect(await run(never, allowed, { ...allowed, incidents: {} })).toEqual({
      said: "",
      sent: [],
    });
  });
});
