// What a person sees of a fix on staging (WAK-33): Wake opens the page a
// check's yes names, as a visitor nobody knows or signed in with the account
// its owner made for this, and photographs it, with the fix and where one still runs what broke, without it. As with a request
// (request.ts), it judges nothing, and it counts only while staging says
// which version it runs, before the picture and after it.
import { messageOf } from "../log";
import { soon } from "../proc-end";
import type { AccessToken } from "./access";
import type { Account, Accounts } from "./accounts";
import { type Chrome, ChromeError, findChrome, startChrome } from "./chrome";
import { photograph, trySignIn } from "./page";
import { type SignIn, type StagingSetting, targetOf } from "./staging";
import { type Dial, openWay } from "./staging-proxy";
import { HIGH, type PageOptions, WIDE } from "./tab";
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

const CLOSE_MS = 10_000;
const TRY_MS = 60_000;
const LATE = { none: "there was no time left for it" };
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
    none: "couldn't sign in: its account was refused less than an hour ago, so Wake doesn't try it yet",
  };
}

function noteRefusal(o: PictureOptions, origin: string): void {
  try {
    o.accounts?.refuse(origin);
  } catch (error) {
    o.say(`that its account was refused couldn't be kept: ${messageOf(error)}`);
  }
}

async function pictureOf(
  o: PictureOptions,
  at: At,
  commit: string,
  program: string,
  unsent: () => void,
): Promise<PictureSide | { none: string }> {
  if (!inTime(o)) return LATE;
  const { origin, also = [] } = at.setting;
  const account = o.signedIn ? await accountAt(at, o) : undefined;
  if (account && "none" in account) return account;
  // A Chrome and a way of its own for each address: what one may reach is no word for the other.
  const way = await openWay(new Set([origin, ...also].map(targetOf)), o.dial, {
    browser: true,
  });
  const asked = new Set<string>();
  let chrome: Chrome | undefined;
  try {
    chrome = await startChrome(program, {
      proxy: way.proxy,
      ...(o.signal ? { signal: o.signal } : {}),
      ...(o.chrome ? { flags: o.chrome.flags } : {}),
    });
    const shot = await soon(
      photograph(chrome, {
        origin,
        path: o.path,
        proxy: way.proxy,
        may: at.ask.may,
        left: o.left,
        asked: (url) => asked.add(targetOf(url)),
        unsent,
        note: (line) => o.say(`${origin}: ${line}`),
        ...(at.ask.access ? { access: at.ask.access } : {}),
        ...(account ? { account } : {}),
      }),
      o.left(),
      LATE,
      o.signal,
    );
    if ("none" in shot) {
      if ("refused" in shot) noteRefusal(o, origin);
      return { none: shot.none };
    }
    if (!(await stillRuns(o, at, commit))) {
      return { none: "it no longer says that it runs that version" };
    }
    return { commit, jpeg: shot.jpeg };
  } catch (error) {
    // Others' words can hold the page's, and one side's trouble is none of the other's.
    return { none: error instanceof ChromeError ? error.message : "Chrome couldn't open it" };
  } finally {
    // Each goes, whatever became of the one before it.
    way.close();
    if (chrome) {
      await soon(chrome.close(), CLOSE_MS, undefined).catch((error: unknown) =>
        o.say(`Chrome's folder is left behind: ${messageOf(error)}`),
      );
    }
    sayRefused(o, at, asked, way.refused);
  }
}

export async function lookAtPage(
  o: PictureOptions,
): Promise<{ seen: Pictures } | { none: string; notYet?: true }> {
  const not = unlisted(o);
  if (not) return { none: not };
  const way = await openWay(new Set(o.settings.map((one) => targetOf(one.origin))), o.dial);
  try {
    const at = await found(o, way.proxy, way.refused);
    if (!inTime(o)) return LATE;
    if (!at.fix) {
      return at.unsure
        ? { none: "staging doesn't say clearly whether it runs the fix" }
        : { none: "no staging listed here runs the fix yet", notYet: true };
    }
    // Asked for last: without the fix there, it is no matter that there is none.
    const program = o.chrome?.program === undefined ? await findChrome() : o.chrome.program;
    if (program === null) return { none: "there is no Chrome on this machine to open it with" };
    let unsent = 0;
    const count = (): void => {
      unsent += 1;
    };
    const after = await pictureOf(o, at.fix, o.commit, program, count);
    if ("none" in after) return { none: `${at.fix.setting.origin}: ${after.none}` };
    const old = at.old ? await pictureOf(o, at.old, o.base, program, count) : null;
    if (old && "none" in old) o.say(`${at.old?.setting.origin}: ${old.none}`);
    if (!inTime(o)) return LATE;
    const before = old && "jpeg" in old ? old : null;
    const detail = [`${WIDE} by ${HIGH}, signed in as ${o.signedIn ? "a test account" : "nobody"}`];
    if (before && Buffer.from(before.jpeg).equals(after.jpeg))
      detail.push("both pictures are identical");
    if (unsent > 0) detail.push(`requests refused, not being GET or HEAD: ${unsent}`);
    return {
      seen: {
        detail: detail.join("; "),
        ...(before ? { before } : {}),
        after,
      },
    };
  } finally {
    way.close();
  }
}

/** Whether the account its owner has just given opens this address; why not, or null. */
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
  let chrome: Chrome | undefined;
  const until = Date.now() + TRY_MS;
  const left = (): number => until - Date.now();
  const asked = new Set<string>();
  try {
    chrome = await startChrome(program, {
      proxy: way.proxy,
      ...(how.chrome ? { flags: how.chrome.flags } : {}),
    });
    const not = await soon(
      trySignIn(chrome, {
        origin,
        path: "/",
        proxy: way.proxy,
        may: async () => left() > 0,
        left,
        asked: (url) => asked.add(targetOf(url)),
        account,
        ...(access ? { access } : {}),
      }),
      left(),
      { none: "there was no answer in time" },
    );
    if (not === null) return null;
    const more = refusedOf(asked, way.refused);
    return more.length > 0
      ? `${not.none}. It asked for ${more.join(", ")}, not listed (--also)`
      : not.none;
  } catch (error) {
    return error instanceof ChromeError ? error.message : "Chrome couldn't open it";
  } finally {
    way.close();
    // It has its answer by now, whatever becomes of the folder.
    if (chrome) await soon(chrome.close(), CLOSE_MS, undefined).catch(() => undefined);
  }
}
