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
      detail: "1280 by 800, signed in as nobody; answered 200, without the fix 200; both identical",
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
      "1280 by 800, signed in as nobody; answered 200, without the fix 200; requests refused: 2",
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

  test("is the one that was asked for, and no server's error, unless it is the older one", async () => {
    const [bad, away] = [new Map<string, number>(), new Set<string>()];
    staging.answer(({ host, path }) => {
      if (path.startsWith("/version?")) return new Response(version.get(host) ?? "none");
      const on = away.has(host) ? `<script>history.replaceState(null, "", "/sorry")</script>` : "";
      return new Response(`<!doctype html><p>${host}</p>${on}`, {
        status: bad.get(host) ?? 200,
        headers: { "content-type": "text/html" },
      });
    });
    const [now, before] = ["staging.example", "old.staging.example"];
    const none = (why: string) => ({ none: `https://staging.example: ${why}` });
    bad.set(now, 503);
    expect(await look()).toEqual(none("the page answered 503"));
    bad.delete(now);
    away.add(now);
    expect(await look()).toEqual(none("the page went on to another one"));
    away.delete(now);
    // What broke may look like anything, and "not found" can be the fix.
    bad.set(now, 404).set(before, 500);
    away.add(before);
    const made = await look();
    expect("seen" in made && made.seen).toMatchObject({
      detail: "1280 by 800, signed in as nobody; answered 404, without the fix 500",
      before: { commit: base },
    });
  }, 90_000);

  test("stands without the older one, when that one hangs", async () => {
    staging.answer(({ host, path }) => {
      if (path.startsWith("/version?")) return new Response(version.get(host) ?? "none");
      if (host.startsWith("old.")) return new Promise(() => {});
      return new Response("<!doctype html><p>Orders</p>", {
        headers: { "content-type": "text/html" },
      });
    });
    const until = Date.now() + 24_000;
    const made = await look({ left: () => until - Date.now() });
    // And with time to spare, for sending it.
    expect(until - Date.now()).toBeGreaterThan(3_000);
    if ("none" in made) throw new Error(made.none);
    expect(made.seen).toMatchObject({
      detail: "1280 by 800, signed in as nobody; answered 200; nothing to compare it with",
      after: { commit },
    });
    expect(made.seen.before).toBeUndefined();
    expect(said.join("\n")).toContain("https://old.staging.example: ");
  }, 60_000);
});

test.skipIf(program === null)(
  "a page stands without the older one, when only the older one's version hangs",
  async () => {
    let asked = 0;
    staging.answer(({ host, path }) => {
      if (host.startsWith("old.") && path.startsWith("/version?")) {
        asked += 1;
        if (asked > 1) return new Promise(() => {});
      }
      if (path.startsWith("/version?")) return new Response(version.get(host) ?? "none");
      return new Response("<!doctype html><p>Orders</p>", {
        headers: { "content-type": "text/html" },
      });
    });
    const until = Date.now() + 21_000;
    const made = await look({ left: () => until - Date.now() });
    expect(asked).toBe(2);
    expect(until - Date.now()).toBeGreaterThan(2_500);
    expect("seen" in made && made.seen.detail).toContain("nothing to compare it with");
  },
  60_000,
);

test("nothing is opened without a Chrome, a listed staging or the fix on it", async () => {
  const chrome = { program: "/bin/false", flags: [] };
  expect(await look({ named: "https://elsewhere.example", chrome })).toEqual({
    none: "the app's staging isn't one its owner listed here",
  });
  version.set("staging.example", "c3".repeat(20));
  expect(await look({ chrome })).toEqual({
    none: "no staging listed here runs the fix yet",
    unlooked: "not yet",
  });
  version.set("staging.example", commit);
  expect(await look({ chrome })).toEqual({
    none: "https://staging.example: Chrome was started and ended",
  });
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
