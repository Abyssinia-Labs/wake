// Signing in on a staging before its page is photographed (sign-in.ts), in
// this machine's own Chrome: which forms fit, and where the account shows.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { Account } from "./access";
import { findChrome } from "./chrome";
import { lookAtPage, signInNow } from "./picture";
import type { StagingSetting } from "./staging";
import { chromeFlags, fakeStaging } from "./test-staging";

const program = await findChrome();
const staging = await fakeStaging();
const commit = "b2".repeat(20);
const account: Account = { name: "ada.reviewer@app.example", password: "Correct horse+7&x" };
const setting: StagingSetting = {
  repo: "acme/widgets",
  origin: "https://staging.example",
  commitAt: "/version",
  pictures: true,
};
const chrome = { flags: chromeFlags(staging.ca) };

// As the owner's own apps do it: the script sends both, and a whole page load follows.
const SEND = `<script>
  addEventListener("submit", async (e) => {
    e.preventDefault();
    const all = new FormData(e.target);
    const headers = { "x-name": all.get("name"), "x-password": all.get("password") };
    const res = await fetch("/api/sign-in", { method: "POST", headers });
    if (res.ok) location.assign("/home"); else e.target.append("That doesn't match.");
  });
</script>`;
const FIELDS = `<input name=name type=email required><input name=password type=password required>`;
const PAGES: Record<string, string> = {
  "/login": `<button type=button onclick="location='/other'">With a key</button><form>${FIELDS}<button>Sign in</button></form>${SEND}`,
  // Asks its backend first whether there is a form at all.
  "/late": `<main id=m>Checking\u2026</main>${SEND}<script>setTimeout(()=>{m.innerHTML=\`<form>${FIELDS}<button>Go</button></form>\`},2500)</script>`,
  // Off until its script is there.
  "/disabled": `<form>${FIELDS.replaceAll("required", "disabled")}<button>Go</button></form>${SEND}<script>setTimeout(()=>{for(const i of document.querySelectorAll("input"))i.disabled=false},2500)</script>`,
  // Another form beside it, for a link by e-mail.
  "/two-forms": `<form><input type=email></form><form>${FIELDS}<button>Go</button></form>${SEND}`,
  "/plain": `<form action="/submitted">${FIELDS}<button>Go</button></form>`,
  "/away": `<form action="https://b.staging.example/take" method=post>${FIELDS}<button>Go</button></form>`,
  "/code": `<form>${FIELDS}<input name=code><button>Go</button></form>${SEND}`,
  // Beside the sign-in itself it tells others, before it, at the same time and after it.
  "/chatty": `<form>${FIELDS}<button>Go</button></form><script>
    const tell = (to) => fetch(to, { method: "POST" }).catch(() => {});
    tell("/before"); addEventListener("submit", () => tell("https://b.staging.example/meanwhile"));
  </script>${SEND}`,
  "/after": `<p>words</p><script>fetch("/then", { method: "POST" }).catch(() => {})</script>`,
  "/home": "<p>Home</p>",
  "/orders": `<p>Orders of ${account.name}</p>`,
  "/secret": `<p>${account.password}</p>`,
  "/guarded": `<form>${FIELDS}</form>`,
};

beforeEach(() => {
  staging.reset();
  staging.answer(({ path, headers }) => {
    if (path.startsWith("/version?")) return new Response(commit);
    if (path === "/api/sign-in") {
      const right =
        headers.get("x-name") === account.name && headers.get("x-password") === account.password;
      const cookie = { "set-cookie": "session=1; Secure; HttpOnly; Path=/" };
      return new Response("", right ? { headers: cookie } : { status: 401 });
    }
    const within = headers.get("cookie")?.includes("session=1") === true;
    const page = path === "/orders" && !within ? "/login" : path;
    return new Response(`<!doctype html><meta charset=utf-8>${PAGES[page] ?? ""}`, {
      headers: { "content-type": "text/html" },
    });
  });
});
afterAll(staging.stop);

const look = (path: string, kept: Account | null = account, over: Partial<StagingSetting> = {}) => {
  const until = Date.now() + 60_000;
  return lookAtPage({
    settings: [{ ...setting, signIn: "/login", ...over }],
    listed: async () => true,
    base: "a1".repeat(20),
    commit,
    path,
    signedIn: true,
    account: async () => kept,
    left: () => until - Date.now(),
    say: () => {},
    dial: staging.dial,
    ca: staging.ca,
    chrome,
  });
};
const tryAt = (signIn: string, its = account): Promise<string | null> =>
  signInNow({ ...setting, signIn }, its, null, { dial: staging.dial, chrome });
/** All that a server could have written down. */
const written = (): string => decodeURIComponent(staging.seen.map((one) => one.path).join("\n"));

describe.skipIf(program === null)("signing in on staging", () => {
  test("opens a page for people who are signed in, without the account on it", async () => {
    const [orders, secret, guarded] = await Promise.all([
      look("/orders"),
      look("/secret"),
      look("/guarded"),
    ]);
    expect(orders).toMatchObject({ seen: { detail: "1280 by 800, signed in as a test account" } });
    expect(secret).toEqual({
      none: "https://staging.example: the page shows the account's password",
    });
    expect(guarded).toEqual({
      none: "https://staging.example: the page asks for a sign-in again, or went on to another address",
    });
  }, 90_000);

  test("fits a form that comes late, is off at first, or has another beside it", async () => {
    const fits = ["/login", "/late", "/disabled", "/two-forms"];
    expect(await Promise.all(fits.map((at) => tryAt(at)))).toEqual(fits.map(() => null));
    expect(written()).not.toContain("/other");
  }, 90_000);

  test("says why where it doesn't, and the password is in no address", async () => {
    const [wrong, plain, away, code, none] = await Promise.all([
      tryAt("/login", { ...account, password: "something else" }),
      tryAt("/plain"),
      tryAt("/away"),
      tryAt("/code"),
      tryAt("/home"),
    ]);
    expect(wrong).toBe("signing in didn't work: the form is still there");
    expect(plain).not.toBeNull();
    expect(away).toBe("its sign-in page leads to another address");
    for (const one of [code, none]) expect(one).toContain("shows no form with one password field");
    expect(written()).not.toContain("horse");
  }, 90_000);

  test("may send its own address a POST for that, and nothing else one", async () => {
    const also = ["https://b.staging.example"];
    const made = await look("/after", account, { signIn: "/chatty", also });
    expect(made).toMatchObject({
      seen: {
        detail:
          "1280 by 800, signed in as a test account; requests refused, not being GET or HEAD: 3",
      },
    });
    const posts = staging.seen.filter((one) => one.method !== "GET").map((one) => one.path);
    expect(posts).toEqual(["/api/sign-in"]);
  }, 60_000);

  test("isn't tried without its account", async () => {
    expect(await look("/orders", null)).toEqual({
      none: "https://staging.example: there is no account to sign in with; give it again",
    });
    expect(written()).not.toContain("/login");
  }, 30_000);
});
