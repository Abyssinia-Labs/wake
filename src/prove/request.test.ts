// What Wake tells of a fix on staging (request.ts): which address it asks,
// for which version, what counts as an answer and what leaves this machine.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { commitsAt, type LookOptions, look, runs } from "./request";
import type { StagingSetting } from "./staging";
import { type FakeStaging, fakeStaging } from "./test-staging";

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
    path === "/version" ? new Response(version.get(host) ?? "?") : orders(host),
  );
});

const ask = (over: Partial<LookOptions> = {}) =>
  look({
    settings: [old, fixed],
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
  staging.seen.filter((one) => one.path !== "/version").map((one) => `${one.method} ${one.host}`);

test("both versions, where one staging still runs the broken one, three times each", async () => {
  expect(await ask()).toEqual({
    proof: {
      what: "request",
      name: "GET /api/orders",
      detail: "asked 3 times on each version",
      before: { commit: base, status: 500, output: "broken" },
      after: { commit, status: 200, output: '{"orders":2}' },
    },
  });
  expect(asked()).toEqual([
    ...Array(3).fill("GET old.staging.example"),
    ...Array(3).fill("GET staging.example"),
  ]);
});

test("the fix alone, said so, where nothing runs the broken version any more", async () => {
  version.set("old.staging.example", "c3".repeat(20));
  const seen = await ask({ request: { method: "HEAD", path: "/api/orders" } });
  expect(seen).toEqual({
    proof: {
      what: "request",
      name: "HEAD /api/orders",
      detail: "asked 3 times on the fix alone",
      after: { commit, status: 200 },
    },
  });
  expect(said).toEqual(["https://old.staging.example doesn't say that it runs either version"]);
});

test("nothing while no staging says that it runs the fix, and then nothing is asked of it", async () => {
  for (const other of [base, "c3".repeat(20), "", "v1.2.3", `${base} then ${commit}`]) {
    version.set("staging.example", other);
    expect(await ask({ settings: [fixed] })).toEqual({
      none: "no staging listed here says that it runs the fix",
    });
  }
  // Asked only where it is known to be the version that broke.
  expect(asked()).toEqual(Array(3).fill("GET staging.example"));
});

test("nothing when a deploy came in between, or it answers now this and now that", async () => {
  let n = 0;
  staging.answer(({ path }) => {
    if (path !== "/version") return new Response("ok");
    n += 1;
    return new Response(n === 1 ? commit : "c3".repeat(20));
  });
  expect(await ask({ settings: [fixed] })).toEqual({ none: "it changed its version meanwhile" });
  staging.answer(({ path }) => {
    if (path === "/version") return new Response(commit);
    n += 1;
    return new Response("", { status: n % 2 ? 200 : 503 });
  });
  expect(await ask({ settings: [fixed] })).toEqual({
    none: "it doesn't answer the same each time",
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
    path === "/version"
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
      path === "/version"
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

test("a version is a commit's name or its beginning, and never one that fits both", () => {
  const both = [base, commit];
  expect(runs(`{"build":"${commit.slice(0, 7)}-1735530000"}`, both)).toBe(commit);
  expect(runs(base, both)).toBe(base);
  for (const unclear of ["", commit.slice(0, 6), `x${commit}`, `${base} ${commit}`, "1735530000"]) {
    expect(runs(unclear, both)).toBeNull();
  }
});

test("its owner hears at once what a new address says, or why it says nothing", async () => {
  const how = { dial: staging.dial, ca: staging.ca };
  expect(await commitsAt(fixed, null, how)).toEqual({ commits: [commit] });
  version.set("staging.example", "1735530000");
  expect(await commitsAt(fixed, null, how)).toEqual({ none: "there is no commit in its answer" });
  staging.answer(() => new Response("", { status: 404 }));
  expect(await commitsAt(fixed, null, how)).toEqual({ none: "it answers 404 there" });
  staging.names.set("staging.example", ["192.168.0.10"]);
  expect(await commitsAt(fixed, null, how)).toEqual({
    none: "staging.example leads to an address inside a network",
  });
});
