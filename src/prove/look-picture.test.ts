// A picture of a fix on staging, from the check's yes to the app: which
// staging, which version, whose consent, and in which order it is sent.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { nextIncidents } from "../commands/incidents";
import { stagingLines, withStaging } from "../commands/staging";
import { withSignIn } from "../commands/staging-sign-in";
import { type Config, defaults } from "../config";
import type { AnyProof, Taken } from "../contract-prove";
import { exec } from "../exec";
import { checkRules } from "../incident-rules";
import { checkAsked } from "../incident-run";
import type { KeyStore } from "../secrets";
import { app, check, fixed, live, newHome, paths, REPO, setUp, tearDown } from "../test-incident";
import { accountOf, forgetUnlisted, isAccount, keepAccess, keepAccount } from "./access";
import { type LookWork, lookAnswer, type Named } from "./look-for-check";
import { readStaging, type StagingSetting } from "./staging";

beforeAll(setUp);
afterAll(tearDown);
beforeEach(newHome);

const DOMAIN = "app.example";
const plain: StagingSetting = { repo: REPO, origin: "https://a.example", commitAt: "/version" };
const one: StagingSetting = {
  ...plain,
  origin: "https://staging.example",
  pictures: true,
  also: ["https://api.example"],
};
const bare: Config = { ...defaults(), repos: { [DOMAIN]: [REPO] } };
const incidents = nextIncidents(bare, "allow", DOMAIN, REPO);
const allowed = withStaging(withStaging(incidents, DOMAIN, plain), DOMAIN, one);
const jpeg = (n: number): Uint8Array => new Uint8Array([0xff, 0xd8, n]);
// The two commits are there once `setUp` has made them.
const seen = () => ({
  detail: "1280 by 800",
  before: { commit: live, jpeg: jpeg(1) },
  after: { commit: fixed, jpeg: jpeg(2) },
});

type Work = LookWork["picture"];
async function run(
  work: Work,
  o: {
    now?: () => Config;
    named?: Partial<Named>;
    takes?: (n: number) => string | null | Promise<string | null>;
    left?: number;
    signal?: AbortSignal;
    taken?: Taken;
    /** Its log, once this has gone wrong. */
    hears?: (line: string) => void;
  } = {},
) {
  const said: string[] = [];
  const events: string[] = [];
  const sent: AnyProof[] = [];
  const takes = o.takes ?? ((n) => `id-${n}`);
  const options = {
    config: allowed,
    readConfig: async () => o.now?.() ?? allowed,
    paths,
    deps: {
      exec,
      herdrUp: async () => false,
      newId: () => "1",
      claude: async () => ({ ok: true }),
    },
    onStart: () => {},
    left: () => o.left ?? 45 * 60_000,
    ...(o.signal ? { signal: o.signal } : {}),
    onEvent: (line: string) => {
      o.hears?.(line);
      said.push(line);
    },
    picture: async (bytes: Uint8Array) => {
      events.push(`picture ${bytes[2]}`);
      return takes(bytes[2] ?? 0);
    },
    prove: async (proof: AnyProof) => {
      events.push(proof.what);
      sent.push(proof);
      return o.taken ?? { taken: true };
    },
  };
  const named = { request: null, picture: { path: "/orders", signedIn: false }, ...o.named };
  await lookAnswer(check(fixed), app("codex"), named, options, {
    request: async () => ({
      proof: { what: "request", name: "GET /a", after: { commit: fixed, status: 200 } },
    }),
    picture: work,
  });
  return { said: said.join("\n"), events, sent };
}

describe("a picture of a fix", () => {
  test("is asked for only where its owner lets Wake take one", () => {
    const o = { folder: "/c", servers: undefined, schema: "/s" };
    const rules = (config: Config) =>
      checkRules({ runName: "x" }, checkAsked(check(fixed), app("codex"), config, o));
    expect(rules(allowed)).toContain("And picture: the one page on staging");
    const without = rules(withStaging(incidents, DOMAIN, plain));
    expect(without).toContain("And picture: null.");
    expect(without).not.toContain("photographs");
    expect(stagingLines(allowed).join("\n")).toContain("which load from https://api.example");
  });

  test("may need a sign-in only where its owner left an account for it", async () => {
    const o = { folder: "/c", servers: undefined, schema: "/s" };
    const { config } = withSignIn(allowed, DOMAIN, REPO, one.origin, "/login");
    const rules = (its: Config) =>
      checkRules({ runName: "x" }, checkAsked(check(fixed), app("codex"), its, o));
    expect(rules(allowed)).toContain("so signedIn is false");
    expect(rules(config)).toContain("signs in with a test account first");
    const named = { picture: { path: "/orders", signedIn: true } };
    let asked: Parameters<Work>[0] | undefined;
    const work: Work = async (its) => {
      asked = its;
      return { seen: seen() };
    };
    const none = await run(work, { named });
    expect(asked).toBeUndefined();
    expect(none).toMatchObject({ events: [], said: expect.stringContaining("no account for it") });
    const { said } = await run(work, { named, now: () => config });
    expect(said).not.toContain("no account");
    expect(asked).toMatchObject({ signedIn: true, settings: [{ ...one, signIn: "/login" }] });
  });

  test("goes to the app first, and then the proof that names it", async () => {
    let asked: Parameters<Work>[0] | undefined;
    const { said, events, sent } = await run(async (o) => {
      asked = o;
      return { seen: seen() };
    });
    // Never an address that is listed for requests alone.
    expect(asked).toMatchObject({ settings: [one], path: "/orders", base: live, commit: fixed });
    expect(events).toEqual(["picture 2", "picture 1", "picture"]);
    expect(sent).toEqual([
      {
        what: "picture",
        name: "/orders",
        detail: "1280 by 800",
        before: { commit: live, picture: "id-1" },
        after: { commit: fixed, picture: "id-2" },
      },
    ]);
    expect(said).toBe("staging, a picture of /orders without the fix and with it, sent to the app");
  });

  test("the request's proof comes first, and is one of its own", async () => {
    const request = { method: "GET", path: "/a" } as const;
    const both = await run(async () => ({ none: "the page shows a token" }), {
      named: { request },
    });
    expect(both.events).toEqual(["request"]);
    expect(both.said).toContain("no picture from staging: the page shows a token");
  });

  test("an app that takes none gets no proof, and one that took only the fix's gets that", async () => {
    const none = await run(async () => ({ seen: seen() }), { takes: () => null });
    expect(none.events).toEqual(["picture 2"]);
    expect(none.said).toBe("no picture from staging: the app takes none, or couldn't be reached");
    const { sent } = await run(async () => ({ seen: seen() }), {
      takes: (n) => (n === 2 ? "id-2" : null),
    });
    expect(sent).toMatchObject([{ after: { picture: "id-2" } }]);
    expect(sent[0]).not.toHaveProperty("before");
  });

  test("stays here when its owner took it back while it was made", async () => {
    let now = allowed;
    const { events, said } = await run(
      async () => {
        now = withStaging(incidents, DOMAIN, { ...one, also: ["https://other.example"] });
        return { seen: seen() };
      },
      { now: () => now },
    );
    expect(events).toEqual([]);
    expect(said).toContain("its owner took it back meanwhile");
  });

  test("sends no second picture once its owner took it back after the first", async () => {
    let now = allowed;
    const { events, sent } = await run(async () => ({ seen: seen() }), {
      now: () => now,
      takes: () => {
        now = incidents;
        return "id";
      },
    });
    expect(events).toEqual(["picture 2"]);
    expect(sent).toEqual([]);
  });

  test("sends nothing more once it was stopped, or its time went by, on the way", async () => {
    const stop = new AbortController();
    const stopped = await run(async () => ({ seen: seen() }), {
      signal: stop.signal,
      takes: () => {
        stop.abort();
        return "id";
      },
    });
    const late = await run(async () => ({ seen: seen() }), {
      left: 2 * 60_000 + 300,
      takes: async () => {
        await Bun.sleep(600);
        return "id";
      },
    });
    for (const { events, sent, said } of [stopped, late]) {
      expect(events).toEqual(["picture 2"]);
      expect(sent).toEqual([]);
      expect(said).toContain("one picture is with the app, without a proof");
    }
  });

  test("looks at the clock too, since what holds this machine up holds a timer up", async () => {
    let slow = false;
    const { events, sent } = await run(async () => ({ seen: seen() }), {
      left: 2 * 60_000 + 400,
      now: () => {
        // A disk that hangs, before the timer had its turn.
        if (slow) Bun.sleepSync(600);
        return allowed;
      },
      takes: () => {
        slow = true;
        return "id";
      },
    });
    expect(events).toEqual(["picture 2"]);
    expect(sent).toEqual([]);
  });

  test("costs the check nothing, whatever goes wrong on the way", async () => {
    let broken = false;
    const unread = await run(async () => ({ seen: seen() }), {
      now: () => {
        if (broken) throw new Error("the config is no JSON");
        return allowed;
      },
      takes: (n) => {
        broken = n === 1;
        return `id-${n}`;
      },
    });
    // It answers, and the log still knows where the pictures are.
    expect(unread.sent).toEqual([]);
    expect(unread.said).toContain("can't be read: the config is no JSON");
    expect(unread.said).toContain("both pictures are with the app, without a proof");
    const hears = (): void => {
      throw new Error("the disk is full");
    };
    expect((await run(async () => ({ seen: seen() }), { hears })).sent).toHaveLength(1);
  });

  test("whoever looks hears of a stop at once, and of the end of its time", async () => {
    const hears: Work = ({ signal }) =>
      new Promise((resolve) => {
        signal?.addEventListener("abort", () => resolve({ none: "it heard" }), { once: true });
      });
    const stop = new AbortController();
    const from = Date.now();
    setTimeout(() => stop.abort(), 50);
    const stopped = await run(hears, { signal: stop.signal });
    expect(stopped).toEqual({ said: "", events: [], sent: [] });
    const late = await run(hears, { left: 2 * 60_000 + 200 });
    expect(late.said).toBe("no picture from staging: it heard");
    expect(Date.now() - from).toBeLessThan(3_000);
  });

  test("one picture doesn't stand for both versions", async () => {
    const { events, said } = await run(async () => ({ seen: seen() }), { takes: () => "id" });
    expect(events).toEqual(["picture 2", "picture 1"]);
    expect(said).toBe(
      "no picture from staging: the app gave both pictures the same id; both pictures are with the app, without a proof",
    );
  });

  test("the log tells pictures that arrived from a proof that didn't", async () => {
    const { said } = await run(async () => ({ seen: seen() }), {
      taken: { taken: false, why: "over" },
    });
    expect(said).toBe(
      "staging, a picture of /orders without the fix and with it, both pictures are with the app, but the proof is kept on this machine only (over)",
    );
  });

  test("ends with its time, and is never begun without it", async () => {
    const hangs: Work = () => new Promise(() => {});
    for (const left of [2 * 60_000 + 200, 60_000]) {
      const { events, said } = await run(hangs, { left });
      expect(events).toEqual([]);
      expect(said).toContain("there was no time left for it");
    }
  }, 10_000);
});

test("an account is for an address with pictures, and goes with its listing", async () => {
  const kept = new Map<string, string>();
  const store: KeyStore = {
    get: async (name) => kept.get(name) ?? null,
    set: async (name, value) => void kept.set(name, value),
    delete: async (name) => void kept.delete(name),
  };
  const account = { name: "ada@app.example", password: "with a space in it" };
  expect(() => withSignIn(allowed, DOMAIN, REPO, plain.origin, "/login")).toThrow("--pictures");
  const { config } = withSignIn(allowed, DOMAIN, REPO, one.origin, "/login?review=1");
  expect(stagingLines(config).join("\n")).toContain("signed in at /login?review=1");
  await keepAccount(one.origin, account, store);
  await keepAccess(one.origin, { id: "id-of-a-token", secret: "secret-of-it" }, store);
  expect(await accountOf(one.origin, store)).toEqual(account);
  expect(await accountOf(plain.origin, store)).toBeNull();
  for (const bad of ["", "short", "two\nlines of it"]) {
    expect(isAccount({ ...account, password: bad })).toBe(false);
  }
  await forgetUnlisted(config, config, store);
  expect(kept.size).toBe(2);
  // Listed again without it: the account goes, and what else is kept there stays.
  await forgetUnlisted(config, withStaging(config, DOMAIN, one), store);
  expect(await accountOf(one.origin, store)).toBeNull();
  expect(kept.size).toBe(1);
});

test("the config keeps the other addresses only beside the consent, and only whole ones", () => {
  const read = (entry: unknown) =>
    readStaging(
      { [DOMAIN]: [entry] },
      (d) => d,
      (v): v is string => v === REPO,
    );
  expect(read(one)).toEqual({ [DOMAIN]: [one] });
  const signs = { ...one, signIn: "/login" };
  expect(read(signs)).toEqual({ [DOMAIN]: [signs] });
  expect(read({ ...one, signIn: "https://elsewhere.example" })).toEqual({ [DOMAIN]: [one] });
  const { pictures: _pictures, ...without } = signs;
  expect(read(without)).toEqual({ [DOMAIN]: [{ ...plain, origin: one.origin }] });
  const bad = {
    ...one,
    also: ["http://api.example", "https://api.example/x", ...(one.also ?? [])],
  };
  expect(read(bad)).toEqual({ [DOMAIN]: [one] });
});
