// Signing in on a staging before its page is photographed (sign-in.ts), in
// this machine's own Chrome: which forms fit, and where the account shows.
import { describe, expect, test } from "bun:test";
import { findChrome } from "./chrome";
import { account, accountsWith, signIn, signIns } from "./test-sign-in";

const program = await findChrome();
const { staging, look, tryAt, written } = await signIns();

describe.skipIf(program === null)("signing in on staging", () => {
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
    const over = { signIn: { ...signIn, at: "/chatty" }, also };
    const made = await look("/after", accountsWith(account), over);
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
    expect(await look("/orders", accountsWith(null))).toEqual({
      none: "https://staging.example: there is no account to sign in with; give it again",
    });
    expect(written()).not.toContain("/login");
  }, 30_000);
});
