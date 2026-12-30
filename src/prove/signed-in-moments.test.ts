// What Wake sees at one moment is no word for another (page.ts, picture.ts):
// a text that comes or goes, a version that changes and is back, and a
// sign-in that was refused before it looked like one.
import { describe, expect, test } from "bun:test";
import { findChrome } from "./chrome";
import { inChrome } from "./in-chrome";
import { shownToAll } from "./page";
import { openWay } from "./staging-proxy";
import { account, accountsWith, FIELDS, setting, signIn, signIns } from "./test-sign-in";
import { chromeFlags } from "./test-staging";

const program = await findChrome();
const commit = "b2".repeat(20);
const base = "a1".repeat(20);
const html = { "content-type": "text/html" };
const foot = (script: string, now = ""): string =>
  `<p>Orders</p><footer id=f>${now}</footer><script>${script}</script>`;
let running = commit;

const { staging, look } = await signIns(
  {
    "/orders-2": "<p>Orders</p>",
    "/routed": `<p>Orders</p><script>history.replaceState(null, "", "#/welcome")</script>`,
    "/placed": `<p>Orders</p><script>history.replaceState(null, "", "#summary")</script>`,
    // Says that it was refused, without its form, and then what is at the foot of every page.
    "/refuses": `<form>${FIELDS}<button>Go</button></form><footer id=f></footer><script>
      addEventListener("submit", async (e) => { e.preventDefault();
        await fetch("/api/sign-in", { method: "POST" });
        document.forms[0].outerHTML = "<p>That doesn't match.</p>";
        setTimeout(() => { f.textContent = "Sign out"; }, 1500); });</script>`,
  },
  ({ path, headers }) => {
    const within = headers.get("cookie")?.includes("session=1") === true;
    if (path.startsWith("/version?")) return new Response(running);
    if (path === "/leaves") {
      // The same for everybody: there while the picture is made, and gone a moment later.
      const page = foot(`setTimeout(() => { f.textContent = ""; }, 3800)`, "Sign out");
      return new Response(`<!doctype html>${page}`, { headers: html });
    }
    if (path === "/busy" && !within) return new Response("Try again.", { status: 503 });
    if (path === "/late") {
      const page = foot(`setTimeout(() => { f.textContent = "Sign out"; }, 3600)`);
      return new Response(`<!doctype html>${page}`, { headers: html });
    }
    // The old version for whoever is photographed, and the fix again by the time of the next visit.
    if (path === "/orders-2") running = within ? base : commit;
    return null;
  },
);
const none = (why: string) => ({ none: `https://staging.example: ${why}` });
const TO_ALL =
  "can't tell whether it is signed in: the page shows its owner's text to everybody, so they have to name another one (--shows)";

describe.skipIf(program === null)("a page of somebody signed in", () => {
  test("isn't proven by a text that was there for everybody at any moment, nor by no answer", async () => {
    const [leaves, busy] = await Promise.all([look("/leaves"), look("/busy")]);
    expect(leaves).toEqual(none(TO_ALL));
    expect(busy).toEqual(
      none("can't tell whether it is signed in: without the account, the page answered 503"),
    );
  }, 90_000);

  test("is compared for all of the time that takes, or not at all", async () => {
    const compared = async (wait: number, ms: number, path = "/late"): Promise<string | null> => {
      const way = await openWay(new Set(["staging.example:443"]), staging.dial, { browser: true });
      const until = Date.now() + ms;
      const left = (): number => until - Date.now();
      const its = { program: program ?? "", proxy: way.proxy, flags: chromeFlags(staging.ca) };
      const o = { origin: setting.origin, path, proxy: way.proxy, may: async () => true, left };
      try {
        // The time around it is longer, so that its own word is heard.
        return await inChrome({ ...its, left: () => 30_000 }, "cut off", async (chrome) =>
          shownToAll(chrome, o, signIn.shows, wait),
        );
      } finally {
        way.close();
      }
    };
    const [short, shown, clear] = await Promise.all([
      compared(9_000, 5_200, "/moves"),
      compared(4_500, 5_200 + 3_000),
      compared(1_000, 20_000, "/moves"),
    ]);
    expect(short).toBe("there was no time left for it");
    expect(shown).toBe(TO_ALL);
    expect(clear).toBeNull();
  }, 60_000);

  test("is another page where the browser ends at another route", async () => {
    const all = [
      look("/routed"),
      look("/routed", undefined, {}, { signedIn: false }),
      look("/placed"),
    ];
    const [routed, plain, placed] = await Promise.all(all);
    expect(routed).toEqual(none("couldn't sign in: the page went on to another one"));
    expect(plain).toEqual(none("the page went on to another one"));
    expect(placed).toHaveProperty("seen");
  }, 60_000);

  test("is of the version that ran while it was made, not only before and after", async () => {
    running = commit;
    expect(await look("/orders-2")).toEqual(none("it no longer says that it runs that version"));
    running = commit;
  }, 60_000);

  test("takes back no try that a page only seemed to welcome", async () => {
    const refused = accountsWith({ ...account, password: "something else" });
    const seen = await look("/orders", refused, { signIn: { ...signIn, at: "/refuses" } });
    expect(seen).toHaveProperty("none");
    expect(refused.noted).toEqual([setting.origin]);
    // It let them in, and the page can't be told from one for everybody.
    const unclear = accountsWith(account);
    expect(await look("/leaves", unclear)).toEqual(none(TO_ALL));
    expect(unclear.noted).toEqual([setting.origin]);
  }, 90_000);
});
