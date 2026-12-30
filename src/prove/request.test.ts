// What Wake tells of a fix on staging (request.ts): which address it asks,
// for which version, what counts as an answer and what leaves this machine.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { type LookOptions, look } from "./request";
import type { StagingSetting } from "./staging";
import { type FakeStaging, fakeStaging } from "./test-staging";
import { commitIn } from "./version-at";
import { commitNow } from "./which-staging";

const base = "a1".repeat(20);
const commit = "b2".repeat(20);
const setting = (host: string): StagingSetting => ({
  repo: "acme/widgets",
  origin: `https://${host}`,
  commitAt: "/version",
});
const [fixed, old] = [setting("staging.example"), setting("old.staging.example")];
const version = new Map<string, string>();

let staging: FakeStaging;
let said: string[] = [];
beforeAll(async () => {
  staging = await fakeStaging();
});
afterAll(() => staging.stop());
const orders = (host: string): Response =>
  host.startsWith("old") ? new Response("broken", { status: 500 }) : Response.json({ orders: 2 });
beforeEach(() => {
  staging.reset();
  said = [];
  version.clear();
  version.set("staging.example", commit).set("old.staging.example", base);
  staging.answer(({ host, path }) =>
    path.startsWith("/version?") ? new Response(version.get(host) ?? "?") : orders(host),
  );
});

const ask = (over: Partial<LookOptions> = {}) =>
  look({
    settings: [old, fixed],
    listed: async () => true,
    base,
    commit,
    request: { method: "GET", path: "/api/orders" },
    left: () => 20_000,
    say: (line) => said.push(line),
    dial: staging.dial,
    ca: staging.ca,
    ...over,
  });
const asked = (): string[] =>
  staging.seen
    .filter((one) => !one.path.startsWith("/version?"))
    .map((one) => `${one.method} ${one.host}`);

test("both versions, where one staging still runs the broken one, three times each", async () => {
  expect(await ask()).toEqual({
    proof: {
      what: "request",
      name: "GET /api/orders",
      detail: "6 requests, 3 on each version",
      before: { commit: base, status: 500, output: "broken" },
      after: { commit, status: 200, output: '{"orders":2}' },
    },
  });
  expect(asked()).toEqual([
    ...Array(3).fill("GET staging.example"),
    ...Array(3).fill("GET old.staging.example"),
  ]);
});

test("the fix alone, said so, where nothing runs the broken version any more", async () => {
  version.set("old.staging.example", "c3".repeat(20));
  const seen = await ask({ request: { method: "HEAD", path: "/api/orders" } });
  expect(seen).toEqual({
    proof: {
      what: "request",
      name: "HEAD /api/orders",
      detail: "3 requests, 3 on the fix",
      after: { commit, status: 200 },
    },
  });
  expect(said).toEqual([
    `https://old.staging.example runs neither version, or doesn't say which: ${"c3".repeat(20)}`,
  ]);
});

test("nothing while no staging says that it runs the fix, and then nothing is asked of it", async () => {
  for (const other of [base, "c3".repeat(20), "", "v1.2.3", `${base} then ${commit}`]) {
    version.set("staging.example", other);
    expect(await ask({ settings: [fixed] })).toEqual({
      none: "no staging listed here says that it runs the fix",
    });
  }
  expect(asked()).toEqual([]);
});

test("nothing when a deploy came in between, or it answers now this and now that", async () => {
  let n = 0;
  staging.answer(({ path }) => {
    if (!path.startsWith("/version?")) return new Response("ok");
    n += 1;
    return new Response(n === 1 ? commit : "c3".repeat(20));
  });
  expect(await ask({ settings: [fixed] })).toEqual({
    none: "https://staging.example: it no longer says that it runs that version",
  });
  // What it answers then is how both versions begin, which says neither.
  const near = `${commit.slice(0, 7)}${"c".repeat(33)}`;
  n = 0;
  staging.answer(({ path }) => {
    if (!path.startsWith("/version?")) return new Response("ok");
    n += 1;
    return new Response(n === 1 ? commit : commit.slice(0, 7));
  });
  expect(await ask({ settings: [fixed], base: near })).toEqual({
    none: "https://staging.example: it no longer says that it runs that version",
  });
  staging.answer(({ path }) => {
    if (path.startsWith("/version?")) return new Response(commit);
    n += 1;
    return new Response("", { status: n % 2 ? 200 : 503 });
  });
  expect(await ask({ settings: [fixed] })).toEqual({
    none: "https://staging.example: it doesn't answer the same each time",
  });
});

test("the staging the app names has to be a listed one, and then only that one has the fix", async () => {
  const none = { none: "the app's staging isn't one its owner listed here" };
  expect(await ask({ named: "https://production.example" })).toEqual(none);
  expect(await ask({ named: "https://staging.example.evil.example/" })).toEqual(none);
  expect(staging.seen).toEqual([]);
  expect(await ask({ named: "https://staging.example/some/page" })).toHaveProperty("proof");
  expect(await ask({ named: "https://old.staging.example" })).toEqual({
    none: "no staging listed here says that it runs the fix",
  });
});

test("a stop or the end of the time sends nothing", async () => {
  const stop = new AbortController();
  stop.abort();
  const none = { none: "there was no time left for it" };
  expect(await ask({ signal: stop.signal })).toEqual(none);
  expect(await ask({ left: () => 0 })).toEqual(none);
  expect(staging.seen).toEqual([]);
});

test("a service token goes to its own address, and leaves in nothing that is told", async () => {
  // Put together here, so that no scanner takes the test for a leak.
  const token = { id: "wake-client.access", secret: `plain${"words"}alone` };
  staging.answer(({ host, path, headers }) =>
    path.startsWith("/version?")
      ? new Response(version.get(host))
      : new Response(
          `you sent ${headers.get("cf-access-client-id")} ${headers.get("cf-access-client-secret")}`,
        ),
  );
  const access = async (origin: string) => (origin === fixed.origin ? token : null);
  const seen = await ask({ settings: [old, { ...fixed, access: true }], access });
  expect(seen).toMatchObject({
    proof: {
      before: { output: "you sent null null" },
      after: { output: "you sent [hidden] [hidden]" },
    },
  });
  const both = staging.seen.map((one) => [one.host, one.headers.get("cf-access-client-id")]);
  expect(new Set(both.map(String))).toEqual(
    new Set(["old.staging.example,", `staging.example,${token.id}`]),
  );
  // Gone from the Keychain: it isn't asked without one.
  staging.seen.length = 0;
  const gone = await ask({ settings: [{ ...fixed, access: true }], access: async () => null });
  expect(gone).toHaveProperty("none");
  expect(staging.seen).toEqual([]);
  expect(said.at(-1)).toContain("its service token isn't on this machine any more");
});

test("of what came back, a person gets the readable beginning, scrubbed", async () => {
  const key = `gh${"p_"}${"a1B2".repeat(9)}`;
  const after = async (body: string | Uint8Array<ArrayBuffer>, type: string) => {
    staging.answer(({ path }) =>
      path.startsWith("/version?")
        ? new Response(commit)
        : new Response(body, { headers: { "content-type": type, "set-cookie": "a=b" } }),
    );
    const seen = await ask({ settings: [fixed], request: { method: "GET", path: `/x?k=${key}` } });
    if ("none" in seen) throw new Error(seen.none);
    expect(seen.proof.name).toBe("GET /x?k=[hidden]");
    return seen.proof.after.output;
  };
  const page = `<!doctype html><title>Orders</title><script>const a = "<p>";</script>
<style>p{}</style><p>Two <b>orders</b></p><!-- ${key} -->`;
  expect(await after(page, "text/html; charset=utf-8")).toBe("Orders\nTwo orders");
  expect(await after(`{"key":"${key}"}`, "application/problem+json")).toBe('{"key":"[hidden]"}');
  expect(await after(new Uint8Array([137, 80, 78, 71]), "image/png")).toBeUndefined();
  expect((await after("line\n".repeat(9_000), "text/plain"))?.length).toBe(1_000);
});

test("a version is one commit's name or its beginning, with a stamp after it, and nothing else", () => {
  const short = commit.slice(0, 12);
  for (const [text, one] of [
    [commit, commit],
    [`${short}-1798618062`, short],
    [`v0.8.0+${short}.20261230`, short],
    [`{"build":"${short}-1735530000"}`, short],
    // The same one, short and whole.
    [`{"sha":"${commit}","short":"${commit.slice(0, 7)}"}`, commit],
    [short.toUpperCase(), short],
  ] as const) {
    expect([text, commitIn(text)]).toEqual([text, { commit: one }]);
  }
  for (const none of ["", "ok", commit.slice(0, 6), `x${commit}`]) {
    expect(commitIn(none)).toEqual({ none: "there is no commit in its answer" });
  }
  // The PR 84 review: a page that named the new commit and the one before was read as the one before.
  for (const two of [`${base} ${commit}`, `${commit} then ${base}`, `${short} built 1798618062`]) {
    expect(commitIn(two)).toHaveProperty("none");
  }
});

test("its owner hears at once what a new address says, or why it says nothing", async () => {
  const how = { dial: staging.dial, ca: staging.ca };
  expect(await commitNow(fixed, null, how)).toEqual({ commit });
  version.set("staging.example", "v1.2");
  expect(await commitNow(fixed, null, how)).toEqual({ none: "there is no commit in its answer" });
  version.set("staging.example", `${commit} ${"word ".repeat(1_000)}`);
  expect(await commitNow(fixed, null, how)).toEqual({ none: "its answer is a whole page" });
  staging.answer(() => new Response("", { status: 404 }));
  expect(await commitNow(fixed, null, how)).toEqual({ none: "it answers 404 there" });
  staging.names.set("staging.example", ["192.168.0.10"]);
  expect(await commitNow(fixed, null, how)).toEqual({
    none: "staging.example leads to an address inside a network",
  });
});

test("a version from a cache isn't known, and is asked for past every cache; the request goes as named", async () => {
  staging.answer(({ path }) =>
    path.startsWith("/version?")
      ? new Response(commit, { headers: { age: "30" } })
      : new Response("ok"),
  );
  expect(await ask({ settings: [fixed] })).toEqual({
    none: "no staging listed here says that it runs the fix",
  });
  expect(said).toEqual([
    "https://staging.example doesn't say which version it runs: its answer comes from a cache",
  ]);
  staging.seen.length = 0;
  staging.answer(({ path }) =>
    path.startsWith("/version?")
      ? new Response(commit)
      : new Response("ok", { headers: { "cf-cache-status": "HIT" } }),
  );
  expect(await ask({ settings: [{ ...fixed, commitAt: "/version?x=1" }] })).toMatchObject({
    proof: { detail: "3 requests, 3 on the fix; answered from a cache" },
  });
  const [first, ...rest] = staging.seen;
  const last = rest.at(-1);
  expect(first?.path).toStartWith("/version?x=1&wake=");
  expect(first?.path).not.toBe(last?.path);
  expect(first?.headers.get("cache-control")).toBe("no-cache");
  expect(rest[0]?.path).toBe("/api/orders");
  expect(rest[0]?.headers.has("cache-control")).toBe(false);
});

test("six requests are the most, however many addresses there are, and none after a deploy came in between", async () => {
  const hosts = ["a", "b", "c", "d"].map((one) => setting(`${one}.staging.example`));
  staging.answer(({ host, path }) =>
    path.startsWith("/version?") ? new Response(host < "c" ? base : commit) : new Response("ok"),
  );
  expect(await ask({ settings: hosts })).toMatchObject({
    proof: { detail: "6 requests, 3 on each version" },
  });
  expect(asked()).toEqual([
    ...Array(3).fill("GET c.staging.example"),
    ...Array(3).fill("GET a.staging.example"),
  ]);
  staging.seen.length = 0;
  let versions = 0;
  staging.answer(({ path }) => {
    if (!path.startsWith("/version?")) return new Response("ok");
    versions += 1;
    return new Response(versions > 4 ? "c3".repeat(20) : commit);
  });
  expect(await ask({ settings: hosts })).toHaveProperty("none");
  expect(asked()).toEqual(Array(3).fill("GET a.staging.example"));
});

test("what the old version can't answer steadily costs only itself, and is counted", async () => {
  let n = 0;
  staging.answer(({ host, path }) => {
    if (path.startsWith("/version?")) return new Response(version.get(host));
    n += 1;
    return new Response("", { status: host.startsWith("old") && n % 2 ? 500 : 200 });
  });
  const seen = await ask();
  expect(seen).toMatchObject({ proof: { detail: "5 requests, 3 on the fix" } });
  expect(seen).not.toHaveProperty("proof.before");
});

test("taken back in the middle, nothing more is asked and nothing comes of it", async () => {
  let left = 3;
  const listed = async () => --left >= 0;
  expect(await ask({ settings: [fixed], listed })).toEqual({
    none: "https://staging.example: it was stopped",
  });
  expect(staging.seen).toHaveLength(3);
});

test("a token store that hangs ends with the time", async () => {
  const until = Date.now() + 200;
  const access = () => new Promise<null>(() => {});
  const settings = [{ ...fixed, access: true as const }];
  expect(await ask({ settings, access, left: () => until - Date.now() })).toEqual({
    none: "there was no time left for it",
  });
  expect(staging.seen).toEqual([]);
});
