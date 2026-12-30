// Which staging a picture is made on, before any Chrome is started
// (picture.ts, which-staging.ts), and the line the app hears with it.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { PROOF_DETAIL } from "../contract-prove";
import { lookAtPage, type PictureOptions } from "./picture";
import { detailOf } from "./picture-detail";
import type { StagingSetting } from "./staging";
import { fakeStaging } from "./test-staging";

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

beforeEach(() => {
  staging.reset();
  version.clear();
  version.set("staging.example", commit).set("old.staging.example", base);
  staging.answer(({ host }) => new Response(version.get(host) ?? "none"));
});
afterAll(staging.stop);

const look = (o: Partial<PictureOptions> = {}): ReturnType<typeof lookAtPage> => {
  const until = Date.now() + 40_000;
  return lookAtPage({
    settings: [fixed, old],
    listed: async () => true,
    ...{ base, commit, path: "/orders", signedIn: false },
    left: () => until - Date.now(),
    say: () => {},
    ...{ dial: staging.dial, ca: staging.ca },
    ...o,
  });
};
const pages = (): string[] =>
  staging.seen.filter((one) => one.path === "/orders").map((one) => one.host);

test("a fix that isn't there yet is told from one nobody can tell of", async () => {
  // Without a Chrome too: where there is nothing to open, it is no matter.
  const chrome = { program: null, flags: [] };
  const at = async (first: string, o: Partial<PictureOptions> = {}) => {
    version.set("staging.example", first);
    return await look({ chrome, ...o });
  };
  const notYet = { none: "no staging listed here runs the fix yet", unlooked: "not yet" };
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

test("every listed staging is asked for the fix before it matters whether Wake may look there", async () => {
  const chrome = { program: null, flags: [] };
  const signIn = { at: "/login", shows: "Sign out" };
  const [plain, signs] = [{ ...fixed }, { ...old, signIn }];
  const at = async (settings: StagingSetting[], o: Partial<PictureOptions> = {}) =>
    await look({ chrome, settings, signedIn: true, ...o });
  const blind = (why: string) => ({ none: `https://staging.example: couldn't look: ${why}` });
  // The older one alone has an account: that isn't "it doesn't run the fix".
  const account = "the page needs a sign-in, and Wake has no account for that address";
  expect(await at([plain, signs])).toEqual(blind(account));
  const { pictures: _pictures, ...bare } = fixed;
  const pictures = "its owner lets Wake take no pictures there";
  // That one is its owner's choice, and no doubt about the fix.
  const none = { ...blind(pictures), unlooked: "not allowed" };
  expect(await at([bare, signs])).toEqual(none as never);
  expect(await at([bare, old], { signedIn: false })).toEqual(none as never);
  // Where two have the fix, it is the one that Wake can look at.
  version.set("old.staging.example", commit);
  const there = { none: "there is no Chrome on this machine to open it with" };
  expect(await at([plain, signs])).toEqual(there);
  expect(await at([signs, plain])).toEqual(there);
  // None has it, and each said so.
  version.set("staging.example", base).set("old.staging.example", base);
  expect(await at([plain, signs])).toMatchObject({ unlooked: "not yet" });
  version.set("staging.example", "none");
  expect(await at([plain, signs])).not.toHaveProperty("unlooked");
});

test("what the app hears of it always fits its line", () => {
  const most = {
    ...{ signedIn: true, status: 404, before: { status: 500, same: true } },
    ...{ alone: false, unsent: 9_999 },
  };
  expect(detailOf(most)).toBe(
    "1280 by 800, signed in as a test account; answered 404, without the fix 500; both identical; requests refused: 9999",
  );
  expect(detailOf(most).length).toBeLessThanOrEqual(PROOF_DETAIL);
  const { before: _before, ...one } = most;
  expect(detailOf({ ...one, alone: true }).length).toBeLessThanOrEqual(PROOF_DETAIL);
});
