// One page of a staging, opened in this machine's Chrome and photographed,
// or the reason why there is no picture. Everything it loads goes through
// Wake's proxy, and past Wake's hand on its requests (tab.ts). The page is
// stopped before anything is blanked, so that what was read is what the
// picture shows.
import { isRecord } from "../contract";
import type { Chrome } from "./chrome";
import { empty, read, shows } from "./page-text";
import { hides } from "./scrub";
import { asksAgain, hasText, type NotIn, signIn } from "./sign-in";
import { isRoute } from "./staging";
import { openPage, type Page, type PageOptions, word } from "./tab";

/** What an app takes of one picture, in bytes (contract-prove.ts). */
const MOST_BYTES = 1024 * 1024;
const QUALITIES = [80, 60, 40, 20];
const LOAD_MS = 20_000;
/** A page that asks its backend first shows something else until then. */
const SETTLE_MS = 3_000;
const MOST_SETTLE_MS = 15_000;
const LOOK_MS = 500;
const GLANCE_MS = 200;

/** `took` is how long after it was asked for: what comes later was on no picture. */
type Shot = { jpeg: Uint8Array; status: number | null; took: number } | NotIn;

const NOT_IN = "couldn't sign in: ";
const LATE = "there was no time left for it";
const NO_ANSWER = "the page didn't answer";
const CANT_TELL = "can't tell whether it is signed in: ";

/** Waits until its text stays the same for a moment; a clock on it only costs the most. */
async function settle(chrome: Chrome, { frames }: Page, left: () => number): Promise<void> {
  const least = Date.now() + SETTLE_MS;
  const end = Date.now() + Math.min(MOST_SETTLE_MS, left());
  let before = "";
  while (Date.now() < end) {
    await Bun.sleep(LOOK_MS);
    // Between two pages there is nothing to read.
    const now = await read(chrome, frames).catch(() => null);
    const text = now && "lines" in now ? now.lines.join("\n") : "";
    if (Date.now() >= least && text === before) return;
    before = text;
  }
}

/** The address of the page as it is now. Chrome tells what follows the `#` apart. */
async function where(chrome: Chrome, { frames }: Page): Promise<string> {
  const { frameTree } = await chrome.send("Page.getFrameTree", {}, frames.page);
  const frame = isRecord(frameTree) && isRecord(frameTree.frame) ? frameTree.frame : {};
  return `${word(frame.url)}${word(frame.urlFragment)}`;
}

/** Whether it is the page that was asked for: a slash at its end or more in its query is no other one. */
function isAt(url: URL, path: string): boolean {
  const asked = new URL(path, url);
  const bare = (one: URL): string => one.pathname.replace(/(?<=.)\/$/, "");
  return (
    bare(url) === bare(asked) &&
    !isRoute(url.hash) &&
    [...asked.searchParams].every(([name, value]) => url.searchParams.getAll(name).includes(value))
  );
}

/** Why what is on the page now may not be photographed, or null. */
async function against(chrome: Chrome, page: Page, o: PageOptions): Promise<string | null> {
  const unready = page.unready();
  if (unready) return unready;
  const url = URL.parse(await where(chrome, page));
  if (url?.origin !== o.origin) return "the page went on to another address";
  const { account } = o;
  if (account || !o.older) {
    const not = account ? NOT_IN : "";
    // It is the page that was asked for, or the picture is one of something else.
    if (!isAt(url, o.path)) return `${not}the page went on to another one`;
    const status = page.status();
    // Without an account a "not found" can be the very fix; a server's own error never is.
    const answered = status !== null && (account ? status >= 200 && status < 300 : status < 500);
    if (!answered) return `${not}the page answered ${status ?? "nothing"}`;
  }
  const now = await read(chrome, page.frames);
  if ("none" in now) return now.none;
  // On this very page, as it is photographed: a session can end between two of them.
  if (account && !hasText(now.lines, account.shows)) {
    return `${NOT_IN}the page doesn't show the text its owner said a signed-in page shows`;
  }
  const all = now.lines.join("\n");
  const own = o.access ? [o.access.id, o.access.secret] : [];
  if (own.some((one) => shows(now.lines, one))) return "the page shows Wake's own service token";
  if (account && shows(now.lines, account.password)) return "the page shows the account's password";
  if (account && shows(now.lines, account.name)) return "the page shows the account's name";
  const kind = hides(all);
  return kind === null ? null : `the page shows ${kind}`;
}

async function shoot(
  chrome: Chrome,
  session: string,
  o: PageOptions,
): Promise<{ jpeg: Uint8Array } | NotIn> {
  // One behind another is never drawn, and then this is never answered.
  await chrome.send("Page.bringToFront", {}, session);
  for (const quality of QUALITIES) {
    // Asked again right before it: its owner may have taken it back while the page settled.
    if (!(await o.may())) return { none: "it was stopped" };
    const how = { format: "jpeg", quality };
    const { data } = await chrome.send("Page.captureScreenshot", how, session);
    const jpeg = Buffer.from(word(data), "base64");
    if (jpeg.length > 0 && jpeg.length <= MOST_BYTES) return { jpeg };
  }
  return { none: "no picture of it is small enough" };
}

/** Goes to `path`, and waits until its page has loaded; why it can't, or null. */
async function goTo(
  chrome: Chrome,
  page: Page,
  path: string,
  o: PageOptions,
): Promise<string | null> {
  // Nothing is asked for without them.
  const unready = page.unready();
  if (unready) return unready;
  if (!(await o.may())) return "it was stopped";
  const url = new URL(path, o.origin).href;
  const loaded = page.loading();
  // Answered once the address has: a staging that never does is no trouble of Chrome's.
  const opened = await chrome
    .send("Page.navigate", { url }, page.frames.page, LOAD_MS)
    .catch(() => null);
  if (!opened) return "the page didn't open in time";
  if (opened.errorText) return "the page couldn't be opened";
  await Promise.race([loaded, chrome.ended, Bun.sleep(Math.min(LOAD_MS, o.left()))]);
  return null;
}

/** Opens its sign-in page and signs in there; why it couldn't, or null. */
async function enter(chrome: Chrome, page: Page, o: PageOptions): Promise<NotIn | null> {
  const { account } = o;
  if (!account) return null;
  const { origin, left } = o;
  const { frames, sending } = page;
  const shut = (await goTo(chrome, page, account.at, o)) ?? page.unready();
  if (shut) return { none: shut };
  const how = { shows: account.shows, sending, trying: o.trying };
  return await signIn(chrome, { frames, origin, account, left, ...how });
}

/** The page as it is photographed: no script writes into it any more, and it is blanked. */
async function still(
  chrome: Chrome,
  { frames }: Page,
  { account }: PageOptions,
): Promise<string | null> {
  for (const session of [frames.page, ...frames.apart.values()]) {
    await chrome.send("Emulation.setScriptExecutionDisabled", { value: true }, session);
  }
  return await empty(chrome, frames, account?.name ?? "");
}

/**
 * Only that: for the owner, who has just given the account (commands/staging-sign-in.ts).
 * Where it led to, and after how long that page had come to rest, still with the owner's text.
 */
export async function trySignIn(
  chrome: Chrome,
  o: PageOptions,
): Promise<{ url: string; took: number } | NotIn> {
  const page = await openPage(chrome, o);
  const from = Date.now();
  const out = await enter(chrome, page, o);
  if (out) return out;
  await settle(chrome, page, o.left);
  const closed = await still(chrome, page, o);
  if (closed) return { none: closed };
  const url = await where(chrome, page);
  if (URL.parse(url)?.origin !== o.origin) return { none: "signing in led to another address" };
  const now = await read(chrome, page.frames);
  if ("none" in now) return now;
  return hasText(now.lines, o.account?.shows ?? "")
    ? { url, took: Date.now() - from }
    : { none: "the page it led to doesn't keep the text that a signed-in page shows" };
}

/**
 * Opens the same page in a Chrome that never signed in: why its owner's text
 * is no sign of anybody being in, or null. It says so only at the end, once it
 * has looked for `wait` after the page was there: a text that was there at any
 * moment is one for everybody, and what couldn't be looked at says nothing.
 */
export async function shownToAll(
  chrome: Chrome,
  o: PageOptions,
  shows: string,
  wait: number,
): Promise<string | null> {
  const page = await openPage(chrome, o);
  const state: { end?: number; not?: string | null } = {};
  const loaded = (not: string | null): void => {
    state.not = not;
    state.end = Date.now() + wait;
  };
  void goTo(chrome, page, o.path, o).then(loaded, () => loaded("the page couldn't be opened"));
  let now: Awaited<ReturnType<typeof read>> | null = null;
  while (state.end === undefined || Date.now() < state.end) {
    if (o.left() <= 0) return LATE;
    await Bun.sleep(GLANCE_MS);
    // Between two pages there is nothing to read.
    now = await read(chrome, page.frames).catch(() => null);
    if (now && "lines" in now && hasText(now.lines, shows)) {
      return `${CANT_TELL}the page shows its owner's text to everybody, so they have to name another one (--shows)`;
    }
  }
  const status = page.status();
  // Refused with nothing to show for it, it has an answer all the same.
  if (status === null) return `${CANT_TELL}without the account, ${state.not ?? NO_ANSWER}`;
  if (status >= 500) return `${CANT_TELL}without the account, the page answered ${status}`;
  const unready = page.unready() ?? (page.crashed() ? "the page crashed" : null);
  if (unready) return `${CANT_TELL}${unready}`;
  if (!now || "none" in now) {
    return `${CANT_TELL}without the account, ${now?.none ?? "the page can't be read"}`;
  }
  return null;
}

export async function photograph(chrome: Chrome, o: PageOptions): Promise<Shot> {
  const page = await openPage(chrome, o);
  const { frames } = page;
  const { account, origin, left } = o;
  const out = await enter(chrome, page, o);
  if (out) return { ...out, none: `${NOT_IN}${out.none}` };
  const from = Date.now();
  const not = await goTo(chrome, page, o.path, o);
  if (not) return { none: not };
  await settle(chrome, page, left);
  if (account && (await asksAgain(chrome, { frames, origin, account, left }))) {
    return { none: `${NOT_IN}the page asks for it again, or went on to another address` };
  }
  const closed = await still(chrome, page, o);
  if (closed) return { none: closed };
  const before = await against(chrome, page, o);
  if (before) return { none: before };
  const shot = await shoot(chrome, frames.page, o);
  const after = await against(chrome, page, o);
  if (after) return { none: after };
  if (page.crashed()) return { none: "the page crashed" };
  return "none" in shot ? shot : { ...shot, status: page.status(), took: Date.now() - from };
}
