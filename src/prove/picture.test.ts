// A page of staging photographed in this machine's own Chrome (picture.ts):
// on which address, for which version, and what its owner hears.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findChrome } from "./chrome";
import { lookAtPage, type PictureOptions } from "./picture";
import type { StagingSetting } from "./staging";
import { chromeFlags, fakeStaging } from "./test-staging";

const program = await findChrome();
const staging = await fakeStaging();
const base = "a1".repeat(20);
const commit = "b2".repeat(20);
const setting = (host: string): StagingSetting => ({
  repo: "acme/widgets",
  origin: `https://${host}`,
  commitAt: "/version",
  pictures: true,
});
const [fixed, old] = [setting("staging.example"), setting("old.staging.example")];
const version = new Map<string, string>();
let page = "<p>Orders</p>";
let said: string[] = [];

beforeEach(() => {
  staging.reset();
  said = [];
  page = "<p>Orders</p>";
  version.clear();
  version.set("staging.example", commit).set("old.staging.example", base);
  staging.answer(({ host, path }) => {
    if (path.startsWith("/version?")) return new Response(version.get(host) ?? "none");
    if (path !== "/orders") return new Response("", { status: 404 });
    return new Response(`<!doctype html>${page}`, { headers: { "content-type": "text/html" } });
  });
});
afterAll(staging.stop);

const look = (o: Partial<PictureOptions> = {}): ReturnType<typeof lookAtPage> => {
  const until = Date.now() + 40_000;
  return lookAtPage({
    settings: [fixed, old],
    listed: async () => true,
    base,
    commit,
    path: "/orders",
    signedIn: false,
    left: () => until - Date.now(),
    say: (line) => said.push(line),
    dial: staging.dial,
    ca: staging.ca,
    chrome: { flags: chromeFlags(staging.ca) },
    ...o,
  });
};
const pages = (): string[] =>
  staging.seen.filter((one) => one.path === "/orders").map((one) => one.host);

describe.skipIf(program === null)("a page of staging", () => {
  test("is photographed with the fix and without it, once each", async () => {
    const made = await look();
    if ("none" in made) throw new Error(made.none);
    expect(made.seen).toMatchObject({
      detail: "1280 by 800, signed in as nobody; both pictures are identical",
      before: { commit: base },
      after: { commit },
    });
    expect(made.seen.after.jpeg[0]).toBe(0xff);
    expect(pages()).toEqual(["staging.example", "old.staging.example"]);
    expect(said).toEqual([]);
  }, 60_000);

  test("says how many requests weren't sent, and nothing of two that differ", async () => {
    staging.answer(({ host, path }) => {
      if (path.startsWith("/version?")) return new Response(version.get(host) ?? "none");
      const post = `<script>fetch("/count",{method:"POST"}).catch(()=>{})</script>`;
      return new Response(`<!doctype html><p>${host}</p>${post}`, {
        headers: { "content-type": "text/html" },
      });
    });
    const made = await look();
    expect("seen" in made && made.seen.detail).toBe(
      "1280 by 800, signed in as nobody; requests refused, not being GET or HEAD: 2",
    );
  }, 60_000);

  test("is none when it then names both versions at once", async () => {
    // The two begin alike, as any two can for seven digits.
    const near = `${commit.slice(0, 7)}${"c".repeat(33)}`;
    let asked = 0;
    staging.answer(({ path }) => {
      if (!path.startsWith("/version?")) {
        return new Response(page, { headers: { "content-type": "text/html" } });
      }
      asked += 1;
      return new Response(asked === 1 ? commit : commit.slice(0, 7));
    });
    expect(await look({ settings: [fixed], base: near })).toEqual({
      none: "https://staging.example: it no longer says that it runs that version",
    });
    expect(asked).toBe(2);
  }, 60_000);

  test("ends at once when it is stopped, not with its time", async () => {
    const stop = new AbortController();
    let from = 0;
    staging.answer(({ path }) => {
      if (path.startsWith("/version?")) return new Response(commit);
      from = Date.now();
      stop.abort();
      // A page that never comes would hold it for its whole time.
      return new Promise(() => {});
    });
    expect(await look({ settings: [fixed], signal: stop.signal })).toHaveProperty("none");
    expect(from).toBeGreaterThan(0);
    expect(Date.now() - from).toBeLessThan(5_000);
  }, 60_000);

  test("names what it asked for elsewhere, and loads that once it is listed", async () => {
    page = `<p>Orders</p><img src="https://cdn.staging.example/a"><script>new WebSocket("wss://live.example")</script>`;
    expect(await look({ settings: [fixed] })).toHaveProperty("seen");
    expect(said).toHaveLength(1);
    expect(said[0]).toStartWith("https://staging.example: the page asked for https://");
    for (const one of ["https://cdn.staging.example", "https://live.example"]) {
      expect(said[0]).toContain(one);
    }
    expect(staging.seen.some((one) => one.host === "cdn.staging.example")).toBe(false);
    said = [];
    const also = ["https://cdn.staging.example"];
    await look({ settings: [{ ...fixed, also }] });
    expect(staging.seen.some((one) => one.host === "cdn.staging.example")).toBe(true);
    expect(said[0]).not.toContain("cdn.staging.example");
  }, 60_000);

  test("is none once another version runs there, and none of the old one costs nothing", async () => {
    page = `<p>Orders</p><script>fetch("/deploy")</script>`;
    staging.answer(({ host, path }) => {
      if (path === "/deploy") version.set(host, "c3".repeat(20));
      if (path.startsWith("/version?")) return new Response(version.get(host) ?? "none");
      return new Response(`<!doctype html>${path === "/orders" ? page : ""}`, {
        headers: { "content-type": "text/html" },
      });
    });
    expect(await look({ settings: [fixed] })).toEqual({
      none: "https://staging.example: it no longer says that it runs that version",
    });
    version.set("staging.example", commit).set("old.staging.example", base);
    page = "<p>Orders</p>";
    const only = await look({ settings: [fixed, { ...old, commitAt: "/gone" }] });
    expect("seen" in only && only.seen.before).toBeUndefined();
  }, 60_000);
});

test("nothing is opened without a Chrome, a listed staging or the fix on it", async () => {
  const chrome = { program: "/bin/false", flags: [] };
  expect(await look({ named: "https://elsewhere.example", chrome })).toEqual({
    none: "the app's staging isn't one its owner listed here",
  });
  version.set("staging.example", "c3".repeat(20));
  expect(await look({ chrome })).toEqual({
    none: "no staging listed here runs the fix yet",
    notYet: true,
  });
  version.set("staging.example", commit);
  expect(await look({ chrome })).toEqual({
    none: "https://staging.example: Chrome was started and ended",
  });
  expect(pages()).toEqual([]);
});

test("a fix that isn't there yet is told from one nobody can tell of", async () => {
  // Without a Chrome too: where there is nothing to open, it is no matter.
  const chrome = { program: null, flags: [] };
  const at = async (first: string, o: Partial<PictureOptions> = {}) => {
    version.set("staging.example", first);
    return await look({ chrome, ...o });
  };
  const notYet = { none: "no staging listed here runs the fix yet", notYet: true };
  const unsure = { none: "staging doesn't say clearly whether it runs the fix" };
  const another = "c3".repeat(20);
  for (const other of [base, another]) expect(await at(other)).toEqual(notYet as never);
  // Nothing, both at once, what both begin with, or no answer to it at all.
  const near = `${commit.slice(0, 7)}${"c".repeat(33)}`;
  expect(await at("no commit")).toEqual(unsure);
  expect(await at(`${base} then ${commit}`)).toEqual(unsure);
  expect(await at(commit.slice(0, 7), { base: near })).toEqual(unsure);
  const token = { settings: [{ ...fixed, access: true as const }], access: async () => null };
  expect(await at(commit, token)).toEqual(unsure);
  // One clear word doesn't speak for the other, unless the app named the one it means.
  version.set("old.staging.example", "none");
  expect(await at(another)).toEqual(unsure);
  expect(await at(another, { named: fixed.origin })).toEqual(notYet as never);
  expect(await at(commit)).toEqual({ none: "there is no Chrome on this machine to open it with" });
  expect(pages()).toEqual([]);
});

test("a folder of Chrome's that can't be removed keeps nothing else open", async () => {
  const dir = await mkdtemp(join(tmpdir(), "wake-stuck-"));
  const program = join(dir, "chrome");
  const lines = [
    "#!/bin/sh",
    `echo "$HOME" > ${dir}/home`,
    `for one in "$@"; do case "$one" in --proxy-server=*) echo "\${one#*=}" > ${dir}/proxy;; esac; done`,
    'mkdir "$HOME/stuck"; touch "$HOME/stuck/a"; chmod 500 "$HOME/stuck"',
  ];
  await Bun.write(program, lines.join("\n"));
  await chmod(program, 0o755);
  try {
    expect(await look({ settings: [fixed], chrome: { program, flags: [] } })).toEqual({
      none: "https://staging.example: Chrome was started and ended",
    });
    const { hostname, port } = new URL((await Bun.file(join(dir, "proxy")).text()).trim());
    const open = await new Promise((resolve) => {
      const socket = connect({ host: hostname, port: Number(port) });
      socket.on("connect", () => resolve(true)).on("error", () => resolve(false));
    });
    expect(open).toBe(false);
  } finally {
    const home = (await Bun.file(join(dir, "home")).text()).trim();
    await chmod(join(home, "stuck"), 0o700).catch(() => undefined);
    await rm(home, { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  }
}, 20_000);
