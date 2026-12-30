// When a picture may say that it is one of somebody signed in (sign-in.ts,
// page.ts), and what becomes of an account that a staging refuses.
import { describe, expect, test } from "bun:test";
import type { Accounts } from "./accounts";
import { findChrome } from "./chrome";
import { account, accountsWith, setting, signIn, signIns } from "./test-sign-in";

const program = await findChrome();
const { staging, look, tryAt } = await signIns(
  {
    // Busy for whoever is in until the text at its foot is there, and at rest long before that for others.
    "/late-foot": `<p id=p>Orders</p><footer id=f></footer><script>
      setTimeout(() => { f.textContent = "Sign out"; }, 5500);</script>`,
  },
  ({ path, headers }) => {
    const within = headers.get("cookie")?.includes("session=1") === true;
    const html = { "content-type": "text/html" };
    if (path === "/api/sign-in" && headers.get("x-password") === "never answered") {
      return new Promise<Response>(() => {});
    }
    if (path === "/late-foot" && within) {
      return new Response(
        `<p id=p>Orders</p><footer id=f></footer><script>
          const busy = setInterval(() => { p.textContent += "."; }, 300);
          setTimeout(() => { f.textContent = "Sign out"; clearInterval(busy); }, 5500);</script>`,
        { headers: html },
      );
    }
    // To whoever isn't in it says no more than that.
    if (path === "/bare" && !within) return new Response("", { status: 401 });
    return null;
  },
);
const none = (why: string) => ({ none: `https://staging.example: ${why}` });
const sent = (): number => staging.seen.filter((one) => one.path === "/api/sign-in").length;

describe.skipIf(program === null)("a picture of somebody signed in", () => {
  test("is of the page that was asked for, open to them, without the account on it", async () => {
    const paths = ["/orders", "/secret", "/guarded", "/expired", "/moves", "/leads-on"];
    const all = await Promise.all(paths.map((path) => look(path)));
    const [orders, secret, guarded, expired, moves, on] = all;
    expect(orders).toMatchObject({
      seen: { detail: "1280 by 800, signed in as a test account; answered 200" },
    });
    expect(secret).toEqual(none("the page shows the account's password"));
    expect(guarded).toEqual(
      none("couldn't sign in: the page asks for it again, or went on to another address"),
    );
    expect(expired).toEqual(none("couldn't sign in: the page answered 401"));
    // A slash, a part of the query or of the page more is still that page.
    expect(moves).toHaveProperty("seen");
    expect(on).toEqual(none("couldn't sign in: the page went on to another one"));
  }, 120_000);

  test("shows on that very page that they are, and to nobody else", async () => {
    const paths = ["/ended", "/foot", "/late-foot", "/bare"];
    const [ended, foot, late, bare] = await Promise.all(paths.map((path) => look(path)));
    // It let them in, and then it didn't know them any more: a 200, on the right path.
    expect(ended).toEqual(
      none(
        "couldn't sign in: the page doesn't show the text its owner said a signed-in page shows",
      ),
    );
    const all =
      "can't tell whether it is signed in: the page shows its owner's text to everybody, so they have to name another one (--shows)";
    expect(foot).toEqual(none(all));
    expect(late).toEqual(none(all));
    expect(bare).toHaveProperty("seen");
  }, 120_000);

  test("isn't told by a text that every page has, however late it is there", async () => {
    expect(await tryAt("/second-foot")).toContain("the page shows its owner's text to everybody");
    // The page it led to is one for everybody too, and only the sign isn't.
    expect(await tryAt("/login")).toBeNull();
  }, 120_000);

  test("needs the owner's sign of it, which no page showed before", async () => {
    const without =
      "after signing in no page showed the text its owner said a signed-in page shows";
    const [second, before, seen] = await Promise.all([
      tryAt("/second"),
      tryAt("/says-so"),
      look("/orders", accountsWith(account), { signIn: { ...signIn, at: "/second" } }),
    ]);
    expect(second).toBe(without);
    expect(before).toContain("already shows the text");
    expect(seen).toEqual(none(`couldn't sign in: ${without}`));
    // One that would say nothing sends no account anywhere.
    expect(sent()).toBe(0);
  }, 90_000);

  test("is tried once with an account that is refused, and says that it waits", async () => {
    const wrong = accountsWith({ ...account, password: "something else" });
    const formless = accountsWith(account);
    const [first] = await Promise.all([
      look("/orders", wrong),
      look("/orders", formless, { signIn: { ...signIn, at: "/code" } }),
    ]);
    expect(first).toEqual(
      none("couldn't sign in: signing in didn't work: the form is still there"),
    );
    // A page without a form refused nothing.
    expect([wrong.noted, formless.noted, sent()]).toEqual([[setting.origin], [], 1]);
    expect(await look("/orders", wrong)).toEqual(
      none(
        "couldn't sign in: a try with its account failed within the last hour, so Wake waits before the next one",
      ),
    );
    expect(sent()).toBe(1);
  }, 90_000);

  test("counts one that was cut short as refused, and sends none it can't write down", async () => {
    const cut = accountsWith({ ...account, password: "never answered" });
    const until = Date.now() + 10_000;
    const late = await look("/orders", cut, {}, { left: () => until - Date.now() });
    expect(late).toEqual(none("there was no time left for it"));
    expect([cut.noted, sent()]).toEqual([[setting.origin], 1]);
    const full: Accounts = {
      ...accountsWith(account),
      refuse: () => {
        throw new Error("the disk is full");
      },
    };
    expect(await look("/orders", full)).toEqual(
      none("couldn't sign in: Wake can't write down that it tries its account"),
    );
    expect(sent()).toBe(1);
    // One that got in is forgiven, once its page has shown it.
    const fits = accountsWith(account);
    expect(await look("/orders", fits)).toHaveProperty("seen");
    expect(fits.noted).toEqual([]);
  }, 90_000);
});
