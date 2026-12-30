// A staging for tests that people sign in to, opened by this machine's own
// Chrome: which form is on which page, and what a look at one of them says.
import { afterAll, beforeEach } from "bun:test";
import type { Account, Accounts } from "./accounts";
import { lookAtPage, type PictureOptions, signInNow } from "./picture";
import type { SignIn, StagingSetting } from "./staging";
import { type Answers, chromeFlags, type FakeStaging, fakeStaging } from "./test-staging";

const commit = "b2".repeat(20);
export const account: Account = {
  name: "ada.reviewer@app.example",
  password: "Correct horse+7&x",
};
export const setting: StagingSetting = {
  repo: "acme/widgets",
  origin: "https://staging.example",
  commitAt: "/version",
  pictures: true,
};
export const signIn: SignIn = { at: "/login", shows: "Sign out" };
/** Where a session begins, for an answer that begins one. */
export const COOKIE = { "set-cookie": "session=1; Secure; HttpOnly; Path=/" };

// As the owner's own apps do it: the script sends both, and a whole page load follows.
export const SEND = `<script>
  addEventListener("submit", async (e) => {
    e.preventDefault();
    const all = new FormData(e.target);
    const headers = { "x-name": all.get("name"), "x-password": all.get("password") };
    const res = await fetch("/api/sign-in", { method: "POST", headers });
    if (res.ok) location.assign("/home"); else e.target.append("That doesn't match.");
  });
</script>`;
export const FIELDS = `<input name=name type=email required><input name=password type=password required>`;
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
  // Right, and then a question for a code: no form any more, and nobody in.
  "/second": `<form>${FIELDS}<button>Go</button></form><script>
    addEventListener("submit", (e) => { e.preventDefault(); document.body.innerHTML = "<p>Enter your code</p><input name=code>"; });
  </script>`,
  // Says what a signed-in page says before anybody is.
  "/says-so": `<a>Sign out</a><form>${FIELDS}<button>Go</button></form>${SEND}`,
  "/home": "<p>Home</p><a style='text-transform:uppercase'>Sign  <b>out</b></a>",
  "/orders": `<p>Orders of ${account.name}</p>`,
  "/expired": "<p>Your session has ended</p>",
  "/moves": `<p>Orders</p><script>history.replaceState(null, "", "/moves/?page=1#top")</script>`,
  "/leads-on": `<p>Orders</p><script>history.replaceState(null, "", "/welcome")</script>`,
  "/secret": `<p>${account.password}</p>`,
  "/guarded": `<form>${FIELDS}</form>`,
};

/** Accounts that are all `kept`, and what is noted of one that was refused. */
export function accountsWith(kept: Account | null): Accounts & { noted: string[] } {
  const noted: string[] = [];
  return {
    noted,
    get: async () => kept,
    refused: (origin) => noted.includes(origin),
    refuse: (origin) => void noted.push(origin),
  };
}

type Look = Awaited<ReturnType<typeof lookAtPage>>;
type SignIns = {
  staging: FakeStaging;
  look: (
    path: string,
    accounts?: Accounts,
    over?: Partial<StagingSetting>,
    more?: Partial<PictureOptions>,
  ) => Promise<Look>;
  tryAt: (at: string, its?: Account) => Promise<string | null>;
  /** All that a server could have written down. */
  written: () => string;
};

/** A staging of the test file's own, closed when it ends; `first` answers before its pages do. */
export async function signIns(
  own: Record<string, string> = {},
  first?: (...seen: Parameters<Answers>) => Response | null,
): Promise<SignIns> {
  const staging = await fakeStaging();
  const chrome = { flags: chromeFlags(staging.ca) };
  const all = { ...PAGES, ...own };
  beforeEach(() => {
    staging.reset();
    staging.answer((seen) => {
      const { path, headers } = seen;
      const said = first?.(seen);
      if (said) return said;
      if (path.startsWith("/version?")) return new Response(commit);
      if (path === "/api/sign-in") {
        const right =
          headers.get("x-name") === account.name && headers.get("x-password") === account.password;
        return new Response("", right ? { headers: COOKIE } : { status: 401 });
      }
      const within = headers.get("cookie")?.includes("session=1") === true;
      const page = path === "/orders" && !within ? "/login" : path;
      return new Response(`<!doctype html><meta charset=utf-8>${all[page] ?? ""}`, {
        status: path === "/expired" ? 401 : 200,
        headers: { "content-type": "text/html" },
      });
    });
  });
  afterAll(staging.stop);
  return {
    staging,
    look: async (path, accounts = accountsWith(account), over = {}, more = {}) => {
      const until = Date.now() + 60_000;
      return await lookAtPage({
        settings: [{ ...setting, signIn, ...over }],
        listed: async () => true,
        base: "a1".repeat(20),
        ...{ commit, path, accounts, chrome },
        signedIn: true,
        left: () => until - Date.now(),
        say: () => {},
        ...{ dial: staging.dial, ca: staging.ca },
        ...more,
      });
    },
    tryAt: async (at, its = account) =>
      await signInNow(setting, { ...its, ...signIn, at }, null, { dial: staging.dial, chrome }),
    written: () => decodeURIComponent(staging.seen.map((one) => one.path).join("\n")),
  };
}
