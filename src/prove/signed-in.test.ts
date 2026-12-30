// When a picture may say that it is one of somebody signed in (sign-in.ts,
// page.ts), and what becomes of an account that a staging refuses.
import { describe, expect, test } from "bun:test";
import { findChrome } from "./chrome";
import { account, accountsWith, setting, signIn, signIns } from "./test-sign-in";

const program = await findChrome();
const { staging, look, tryAt } = await signIns();
const none = (why: string) => ({ none: `https://staging.example: ${why}` });
const sent = (): number => staging.seen.filter((one) => one.path === "/api/sign-in").length;

describe.skipIf(program === null)("a picture of somebody signed in", () => {
  test("is of the page that was asked for, open to them, without the account on it", async () => {
    const paths = ["/orders", "/secret", "/guarded", "/expired", "/moves", "/leads-on"];
    const all = await Promise.all(paths.map((path) => look(path)));
    const [orders, secret, guarded, expired, moves, on] = all;
    expect(orders).toMatchObject({ seen: { detail: "1280 by 800, signed in as a test account" } });
    expect(secret).toEqual(none("the page shows the account's password"));
    expect(guarded).toEqual(
      none("couldn't sign in: the page asks for it again, or went on to another address"),
    );
    expect(expired).toEqual(none("couldn't sign in: the page answered 401"));
    // A slash, a part of the query or of the page more is still that page.
    expect(moves).toHaveProperty("seen");
    expect(on).toEqual(none("couldn't sign in: the page went on to another one"));
  }, 90_000);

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
        "couldn't sign in: its account was refused less than an hour ago, so Wake doesn't try it yet",
      ),
    );
    expect(sent()).toBe(1);
  }, 90_000);
});
