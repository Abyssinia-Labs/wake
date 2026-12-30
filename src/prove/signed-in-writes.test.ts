// Every way we know in which a page could send something that isn't a read,
// tried in this machine's own Chrome once Wake is signed in, and while it
// signs in (tab.ts). What the server saw is what counts.
import { describe, expect, test } from "bun:test";
import { findChrome } from "./chrome";
import { account, accountsWith, COOKIE, FIELDS, signIn, signIns } from "./test-sign-in";

const program = await findChrome();
const OTHER = "https://b.staging.example";
const POST = '{ method: "POST", body: "a" }';
const quiet = (call: string): string => `${call}.catch(() => {});`;
const own = (by: string): string => quiet(`fetch("/w-${by}", ${POST})`);
const both = (by: string): string => own(by) + quiet(`fetch("${OTHER}/w-${by}-other", ${POST})`);
const run = (script: string): string => `<p>words</p><script>${script}</script>`;
const asks = '{ method: "OPTIONS", headers: { "access-control-request-method": "GET" } }';

/** After the sign-in: what the page at each does. */
const AFTER: Record<string, string> = {
  "/fetch": run(both("fetch")),
  "/form": `<p>words</p><form id=f method=post action=/w-form></form><script>f.submit()</script>`,
  "/form-in-frame": `<p>words</p><iframe name=in></iframe><form id=f method=post target=in action=/w-framed></form><script>f.submit()</script>`,
  "/beacon": run(
    `navigator.sendBeacon("/w-beacon", "a"); navigator.sendBeacon("${OTHER}/w-beacon-other", "a");`,
  ),
  "/service": run(`navigator.serviceWorker.addEventListener("controllerchange", () => {
    ${quiet('fetch("/through-service")')} }); navigator.serviceWorker.register("/service.js");`),
  "/shared": run('new SharedWorker("/shared.js");'),
  "/frames": `<p>words</p><iframe src=/framed></iframe><iframe src="${OTHER}/framed-other"></iframe>`,
  "/window": `<p>words</p><form id=f method=post target=_blank action=/w-window-form></form><script>
    window.open("/opened"); f.submit();</script>`,
  "/options": run(
    `${quiet(`fetch("/w-options", ${asks})`)}${quiet(`fetch("${OTHER}/w-options-other", ${asks})`)}`,
  ),
};
const PARTS: Record<string, string> = {
  "/framed": run(both("frame")),
  "/framed-other": run(own("frame-other")),
  "/opened": run(own("opened")),
};
const SCRIPTS: Record<string, string> = {
  // As it starts, and in place of a read of the page's own.
  "/service.js": `${both("service")} addEventListener("install", () => skipWaiting());
    addEventListener("activate", (e) => e.waitUntil(clients.claim()));
    addEventListener("fetch", (e) => { if (e.request.url.endsWith("/through-service"))
      e.respondWith(fetch("/w-instead", ${POST}).catch(() => new Response("none"))); });`,
  "/shared.js": both("shared"),
  // Goes on from the sign-in page into the next one, for as long as it lives.
  "/on.js": `setInterval(() => { ${own("on")} }, 50); addEventListener("install", () => skipWaiting());`,
};

/** While it signs in: where the form's own POST is sent on to. */
const REDIRECTS = [307, 308].flatMap((status) =>
  ["own", "other"].flatMap((to) =>
    ["fetch", "form"].map((by) => ({ status, to, by, at: `/${by}-${status}-${to}` })),
  ),
);
const byScript = (then: string): string => `<form>${FIELDS}<button>Go</button></form><script>
  addEventListener("submit", async (e) => { e.preventDefault(); ${then} });</script>`;
const DURING: Record<string, string> = {
  ...Object.fromEntries(
    REDIRECTS.map(({ by, at }) => [
      at,
      by === "form"
        ? `<form method=post action="/go${at}">${FIELDS}<button>Go</button></form>`
        : byScript(`${quiet(`await fetch("/go${at}", ${POST})`)} location.assign("/home");`),
    ]),
  ),
  "/twice": byScript(`await fetch("/begin", ${POST}); await fetch("/w-second", ${POST});
    ${quiet(`await fetch("${OTHER}/w-second-other", ${POST})`)} location.assign("/home");`),
  "/goes-on":
    byScript(`await navigator.serviceWorker.register("/on.js"); new SharedWorker("/on.js");
    await fetch("/begin", ${POST}); location.assign("/home");`),
};

const { staging, look } = await signIns(
  { ...AFTER, ...PARTS, ...DURING },
  ({ path, host, headers }) => {
    const script = SCRIPTS[path];
    if (script) return new Response(script, { headers: { "content-type": "text/javascript" } });
    const [, status, to] = /^\/go\/\w+-(\d+)-(\w+)$/.exec(path) ?? [];
    if (status) {
      const location = to === "other" ? `${OTHER}/taken` : "/begin";
      return new Response("", { status: Number(status), headers: { location } });
    }
    if (path === "/begin") {
      return new Response("<p>Home</p><a>Sign out</a>", {
        headers: { ...COOKIE, "content-type": "text/html" },
      });
    }
    // Only who is signed in sees that; any other host lets every page read it.
    if (path === "/home" && !headers.get("cookie")) return new Response("Who are you?");
    if (host !== "staging.example" && !path.startsWith("/framed")) {
      return new Response("ok", { headers: { "access-control-allow-origin": "*" } });
    }
    return null;
  },
);
const also = [OTHER];
const see = async (path: string, at = "/login"): Promise<string> => {
  const made = await look(path, accountsWith(account), { signIn: { ...signIn, at }, also });
  return "seen" in made ? made.seen.detail : made.none;
};
/** What the server saw that isn't a read. */
const writes = (): string[] =>
  staging.seen
    .filter((one) => !/^(?:GET|HEAD)$/.test(one.method))
    .map((one) => `${one.method} ${one.path}`);
const SEEN = "1280 by 800, signed in as a test account";
const refused = (n: number): string => `${SEEN}; requests refused, not being GET or HEAD: ${n}`;
const OUT = "https://staging.example: couldn't sign in: ";

describe.skipIf(program === null)("somebody signed in", () => {
  test("changes nothing there afterwards, by any way a page has", async () => {
    const ways = Object.keys(AFTER);
    const said = new Map<string, string>();
    // A few browsers at a time.
    for (let i = 0; i < ways.length; i += 5) {
      const some = ways.slice(i, i + 5);
      const all = await Promise.all(some.map((path) => see(path)));
      for (const [n, path] of some.entries()) said.set(path, all[n] ?? "");
    }
    // The sign-in's own, once in each browser, and nothing beside it.
    expect(writes()).toEqual(ways.map(() => "POST /api/sign-in"));
    // Each was tried: what Wake refused is counted, to the address itself and to another.
    expect(Object.fromEntries(said)).toEqual({
      "/fetch": refused(2),
      // The page itself would have gone there, and is an error's now.
      "/form": `${OUT}the page asks for it again, or went on to another address`,
      "/form-in-frame": refused(1),
      "/beacon": refused(2),
      // And one more in place of a read of the page's.
      "/service": refused(3),
      "/shared": refused(2),
      "/frames": refused(3),
      // Chrome opens no other window, so there is nothing to refuse.
      "/window": SEEN,
      "/options": refused(2),
    });
    expect(staging.seen.some((one) => one.path === "/opened")).toBe(false);
  }, 120_000);

  test("may POST to its own address alone while it signs in, wherever that sends it", async () => {
    const said = await Promise.all(REDIRECTS.map(async ({ at }) => [at, await see("/orders", at)]));
    const its = (to: string) => REDIRECTS.filter((one) => one.to === to);
    // A 307 and a 308 send the same again: on this address they arrive, and nowhere else.
    expect(writes().sort()).toEqual(
      [
        ...its("own").map(() => "POST /begin"),
        ...REDIRECTS.map(({ at }) => `POST /go${at}`),
      ].sort(),
    );
    expect(staging.seen.filter((one) => one.path === "/taken")).toEqual([]);
    for (const [at, what] of said) {
      if (its("own").some((one) => one.at === at)) expect([at, what]).toEqual([at, SEEN]);
      else expect(what).toStartWith(OUT);
    }
  }, 90_000);

  test("may do so more than once in that time, and not once it is over", async () => {
    const [twice, on] = await Promise.all([see("/orders", "/twice"), see("/moves", "/goes-on")]);
    // It is a stretch of time, not one request: a second one to the address goes through.
    expect(writes()).toContain("POST /w-second");
    expect(writes()).not.toContain("POST /w-second-other");
    expect(twice).toBe(refused(1));
    // Workers of the sign-in page live on, and go on asking.
    expect(on).toStartWith(`${SEEN}; requests refused`);
    expect(writes()).toContain("POST /w-on");
    const all = staging.seen.map((one) => `${one.method} ${one.path}`);
    expect(all.slice(all.indexOf("GET /moves"))).not.toContain("POST /w-on");
  }, 60_000);
});
