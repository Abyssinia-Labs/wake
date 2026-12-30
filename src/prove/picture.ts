// What a person sees of a fix on staging (WAK-33): Wake opens the page a
// check's yes names, as a visitor nobody knows or signed in with the account
// its owner made for this, and photographs it, with the fix and where one still runs what broke, without it. As with a request
// (request.ts), it judges nothing, and it counts only while staging says
// which version it runs, before the picture and after it.
import { messageOf } from "../log";
import { soon } from "../proc-end";
import type { Unlooked } from "../verdict";
import type { AccessToken } from "./access";
import type { Account, Accounts } from "./accounts";
import { ChromeError, findChrome } from "./chrome";
import { inChrome } from "./in-chrome";
import { photograph, shownToAll, trySignIn } from "./page";
import { detailOf } from "./picture-detail";
import { type SignIn, type StagingSetting, targetOf } from "./staging";
import { type Dial, openWay } from "./staging-proxy";
import type { PageOptions } from "./tab";
import { type At, found, inTime, stillRuns, unlisted, type WhereOptions } from "./which-staging";

export type PictureSide = { commit: string; jpeg: Uint8Array };
export type Pictures = { detail: string; before?: PictureSide; after: PictureSide };
export type PictureOptions = WhereOptions & {
  path: string;
  /** Whether it is one for people who are signed in: only where the owner left an account. */
  signedIn: boolean;
  accounts?: Accounts;
  /** What a test needs of Chrome beside Wake's own, and which it is. */
  chrome?: { program?: string | null; flags: readonly string[] };
};

const TRY_MS = 2 * 60_000;
/** A page that shows more only after a while shows it to nobody signed in as well, by then. */
const LONGER_MS = 1_000;
/** What the picture without the fix leaves of the time, for the other to be sent in. */
const SPARE_MS = 60_000;
const LATE = { none: "there was no time left for it" };
const OTHER_VERSION = { none: "it no longer says that it runs that version" };
/** Named in the log, for the owner to list; a page can ask for any number. */
const MOST_HOSTS = 8;

/** The addresses a page asked for and didn't get, a few of them. */
function refusedOf(asked: ReadonlySet<string>, refused: readonly string[]): string[] {
  const all = [...asked].filter((one) => refused.some((why) => why.startsWith(`${one} `)));
  const more = all.length > MOST_HOSTS ? [`and ${all.length - MOST_HOSTS} more`] : [];
  return [...all.slice(0, MOST_HOSTS).map((one) => `https://${one.replace(/:443$/, "")}`), ...more];
}

/** Says them in the log, so that its owner knows what to list. */
function sayRefused(o: PictureOptions, at: At, asked: Set<string>, refused: readonly string[]) {
  const all = refusedOf(asked, refused).join(", ");
  if (all) o.say(`${at.setting.origin}: the page asked for ${all}, which isn't listed (--also)`);
}

/** The account for an address, unless there is none, or it was refused there a while ago. */
async function accountAt(
  { setting: { origin, signIn } }: At,
  o: PictureOptions,
): Promise<NonNullable<PageOptions["account"]> | { none: string }> {
  const { accounts } = o;
  const kept =
    signIn && accounts ? await soon(accounts.get(origin), o.left(), null, o.signal) : null;
  if (!kept || !signIn) return { none: "there is no account to sign in with; give it again" };
  try {
    if (!accounts?.refused(origin)) return { ...kept, ...signIn };
  } catch (error) {
    o.say(`which accounts were refused can't be read: ${messageOf(error)}`);
    return { none: "couldn't sign in: Wake can't tell whether its account was refused before" };
  }
  return {
    none: "couldn't sign in: a try with its account failed within the last hour, so Wake waits before the next one",
  };
}

/** Before the account is sent, and once its page proved that it got in: whatever ends it in between, it didn't. */
function noteTry(o: PictureOptions, origin: string, now: boolean): void {
  try {
    if (now) o.accounts?.refuse(origin);
    else o.accounts?.forgive(origin);
  } catch (error) {
    o.say(`${origin}: how its account fared can't be written down: ${messageOf(error)}`);
    if (now) throw error;
  }
}

type Look = { at: At; commit: string; program: string; older: boolean; unsent: () => void };
type Seen = PictureSide & { status: number | null };

async function pictureOf(
  o: PictureOptions,
  { at, commit, program, older, unsent }: Look,
): Promise<Seen | { none: string }> {
  if (!inTime(o)) return LATE;
  const { origin, also = [] } = at.setting;
  const account = o.signedIn ? await accountAt(at, o) : undefined;
  if (account && "none" in account) return account;
  // A Chrome and a way of its own for each address: what one may reach is no word for the other.
  const way = await openWay(new Set([origin, ...also].map(targetOf)), o.dial, {
    browser: true,
  });
  const asked = new Set<string>();
  const { left, signal } = o;
  const say = (line: string): void => o.say(`${origin}: ${line}`);
  const its = { program, proxy: way.proxy, signal, flags: o.chrome?.flags, left, say };
  const page = {
    ...{ origin, path: o.path, proxy: way.proxy, may: at.ask.may, left, note: say },
    ...(at.ask.access ? { access: at.ask.access } : {}),
  };
  try {
    const shot = await inChrome(
      its,
      LATE,
      async (chrome) =>
        await photograph(chrome, {
          ...page,
          ...{ older, unsent, asked: (url) => asked.add(targetOf(url)) },
          ...(account ? { account, trying: () => noteTry(o, origin, true) } : {}),
        }),
    );
    if ("none" in shot) return shot;
    // Right after it: by the end of what follows, another one could run there and be gone again.
    if (!(await stillRuns(o, at, commit))) return OTHER_VERSION;
    if (account) {
      // Another Chrome, so that nothing of the sign-in is left in it, and a moment longer than the picture took.
      const not = await inChrome(
        its,
        LATE.none,
        async (chrome) => await shownToAll(chrome, page, account.shows, shot.took + LONGER_MS),
      );
      if (not) return { none: not };
      noteTry(o, origin, false);
      if (!(await stillRuns(o, at, commit))) return OTHER_VERSION;
    }
    return { commit, jpeg: shot.jpeg, status: shot.status };
  } catch (error) {
    // Others' words can hold the page's, and one side's trouble is none of the other's.
    return { none: error instanceof ChromeError ? error.message : "Chrome couldn't open it" };
  } finally {
    way.close();
    sayRefused(o, at, asked, way.refused);
  }
}

/** Why Wake can't look at the page on an address that its owner listed, or null. */
function blind({ pictures, signIn }: StagingSetting, signedIn: boolean): string | null {
  if (!pictures) return "couldn't look: its owner lets Wake take no pictures there";
  return signedIn && !signIn
    ? "couldn't look: the page needs a sign-in, and Wake has no account for that address"
    : null;
}

/** The page without the fix, beside the one with it: whatever becomes of it, that one stands. */
async function olderOf(
  o: PictureOptions,
  { at, ...look }: Omit<Look, "at" | "commit" | "older"> & { at: At },
): Promise<Seen | null> {
  // One end for all that is done for it, before the time in which the other is sent.
  const spare = Math.min(SPARE_MS, o.left() / 3);
  const end = Date.now() + o.left() - spare;
  const left = (): number => end - Date.now();
  const its = { ...at, ask: { ...at.ask, left } };
  const none = blind(at.setting, o.signedIn);
  const making = none
    ? Promise.resolve({ none })
    : pictureOf({ ...o, left }, { ...look, at: its, commit: o.base, older: true });
  // Putting its things away comes out of what was spared.
  const old = await soon(making, left() + spare / 3, LATE, o.signal).catch((error: unknown) => ({
    none: messageOf(error),
  }));
  if (!("none" in old)) return old;
  o.say(`${at.setting.origin}: ${old.none}`);
  return null;
}

/** Every listed address is asked which version it runs, and only then whether Wake may look there. */
export async function lookAtPage(
  given: PictureOptions,
): Promise<{ seen: Pictures } | { none: string; unlooked?: Unlooked }> {
  const { signedIn } = given;
  const o = { ...given, fits: (one: StagingSetting) => blind(one, signedIn) === null };
  const not = unlisted(o);
  if (not) return { none: not };
  const way = await openWay(new Set(o.settings.map((one) => targetOf(one.origin))), o.dial);
  try {
    const at = await found(o, way.proxy, way.refused);
    if (!inTime(o)) return LATE;
    if (!at.fix) {
      return at.unsure
        ? { none: "staging doesn't say clearly whether it runs the fix" }
        : { none: "no staging listed here runs the fix yet", unlooked: "not yet" };
    }
    const { origin } = at.fix.setting;
    const none = blind(at.fix.setting, signedIn);
    // That its owner allows none is their choice, and no doubt about the fix.
    if (none && !at.fix.setting.pictures) {
      return { none: `${origin}: ${none}`, unlooked: "not allowed" };
    }
    if (none) return { none: `${origin}: ${none}` };
    // Asked for last: without the fix there, it is no matter that there is none.
    const program = o.chrome?.program === undefined ? await findChrome() : o.chrome.program;
    if (program === null) return { none: "there is no Chrome on this machine to open it with" };
    let unsent = 0;
    const look = {
      program,
      unsent: (): void => {
        unsent += 1;
      },
    };
    const after = await pictureOf(o, { ...look, at: at.fix, commit: o.commit, older: false });
    if ("none" in after) return { none: `${origin}: ${after.none}` };
    const before = at.old ? await olderOf(o, { ...look, at: at.old }) : null;
    // Whoever stopped it stopped both. Anything else ends the older one alone.
    if (o.signal?.aborted) return LATE;
    const same = before !== null && Buffer.from(before.jpeg).equals(after.jpeg);
    const detail = detailOf({
      ...{ signedIn, unsent, status: after.status },
      ...(before ? { before: { status: before.status, same } } : {}),
      alone: at.old !== undefined && before === null,
    });
    const side = ({ commit, jpeg }: Seen): PictureSide => ({ commit, jpeg });
    return {
      seen: { detail, ...(before ? { before: side(before) } : {}), after: side(after) },
    };
  } finally {
    way.close();
  }
}

/** Whether the account its owner has just given opens this address, and their text tells that it does; why not, or null. */
export async function signInNow(
  { origin, also = [] }: StagingSetting,
  account: Account & SignIn,
  access: AccessToken | null,
  how: { dial?: Dial; chrome?: PictureOptions["chrome"] } = {},
): Promise<string | null> {
  const program = how.chrome?.program ?? (await findChrome());
  if (program === null) return "there is no Chrome on this machine to try it with";
  const hosts = new Set([origin, ...also].map(targetOf));
  const way = await openWay(hosts, how.dial, { browser: true });
  const until = Date.now() + TRY_MS;
  const left = (): number => until - Date.now();
  const asked = new Set<string>();
  const its = { program, proxy: way.proxy, flags: how.chrome?.flags, left };
  const page = {
    ...{ origin, path: "/", proxy: way.proxy, may: async () => left() > 0, left },
    ...(access ? { access } : {}),
  };
  const late = { none: "there was no answer in time" };
  try {
    const at = await inChrome(
      its,
      late,
      async (chrome) =>
        await trySignIn(chrome, { ...page, account, asked: (url) => asked.add(targetOf(url)) }),
    );
    if ("none" in at) {
      const more = refusedOf(asked, way.refused);
      return more.length > 0
        ? `${at.none}. It asked for ${more.join(", ")}, not listed (--also)`
        : at.none;
    }
    const { url, took } = at;
    return await inChrome(
      its,
      late.none,
      async (chrome) =>
        await shownToAll(chrome, { ...page, path: url }, account.shows, took + LONGER_MS),
    );
  } catch (error) {
    return error instanceof ChromeError ? error.message : "Chrome couldn't open it";
  } finally {
    way.close();
  }
}
