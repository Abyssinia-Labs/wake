// One page of a staging, opened in this machine's Chrome and photographed,
// or the reason why there is no picture. Everything it loads goes through
// Wake's proxy, and past Wake's hand on its requests (tab.ts). The page is
// stopped before anything is blanked, so that what was read is what the
// picture shows.
import { isRecord } from "../contract";
import type { Chrome } from "./chrome";
import { empty, read, shows } from "./page-text";
import { hides } from "./scrub";
import { asksAgain, type NotIn, signIn } from "./sign-in";
import { openPage, type Page, type PageOptions, word } from "./tab";

/** What an app takes of one picture, in bytes (contract-prove.ts). */
const MOST_BYTES = 1024 * 1024;
const QUALITIES = [80, 60, 40, 20];
const LOAD_MS = 20_000;
/** A page that asks its backend first shows something else until then. */
const SETTLE_MS = 3_000;
const MOST_SETTLE_MS = 15_000;
const LOOK_MS = 500;

type Shot = { jpeg: Uint8Array } | NotIn;

const NOT_IN = "couldn't sign in: ";

/** Waits until its text stays the same for a moment; a clock on it only costs the most. */
async function settle(chrome: Chrome, { frames }: Page, left: () => number): Promise<void> {
  const from = Date.now();
  let before = "";
  while (Date.now() - from < Math.min(MOST_SETTLE_MS, left())) {
    await Bun.sleep(LOOK_MS);
    const now = await read(chrome, frames);
    const text = "lines" in now ? now.lines.join("\n") : "";
    if (Date.now() - from >= SETTLE_MS && text === before) return;
    before = text;
  }
}

/** Whether it is the page that was asked for: a slash at its end or more in its query is no other one. */
function isAt(url: URL, path: string): boolean {
  const asked = new URL(path, url);
  const bare = (one: URL): string => one.pathname.replace(/(?<=.)\/$/, "");
  return (
    bare(url) === bare(asked) &&
    [...asked.searchParams].every(([name, value]) => url.searchParams.getAll(name).includes(value))
  );
}

/** Why what is on the page now may not be photographed, or null. */
async function against(chrome: Chrome, page: Page, o: PageOptions): Promise<string | null> {
  const unready = page.unready();
  if (unready) return unready;
  const { frameTree } = await chrome.send("Page.getFrameTree", {}, page.frames.page);
  const frame = isRecord(frameTree) && isRecord(frameTree.frame) ? frameTree.frame : {};
  const url = URL.parse(word(frame.url));
  if (url?.origin !== o.origin) return "the page went on to another address";
  const { account } = o;
  // Signed in is the page that was asked for, or it is one for whoever isn't.
  if (account && !isAt(url, o.path)) return `${NOT_IN}the page went on to another one`;
  const status = page.status();
  if (account && (status === null || status < 200 || status > 299)) {
    return `${NOT_IN}the page answered ${status ?? "nothing"}`;
  }
  const now = await read(chrome, page.frames);
  if ("none" in now) return now.none;
  const all = now.lines.join("\n");
  const own = o.access ? [o.access.id, o.access.secret] : [];
  if (own.some((one) => shows(now.lines, one))) return "the page shows Wake's own service token";
  if (account && shows(now.lines, account.password)) return "the page shows the account's password";
  if (account && shows(now.lines, account.name)) return "the page shows the account's name";
  const kind = hides(all);
  return kind === null ? null : `the page shows ${kind}`;
}

async function shoot(chrome: Chrome, session: string, o: PageOptions): Promise<Shot> {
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
  return await signIn(chrome, { frames, origin, account, left, shows: account.shows, sending });
}

/** Only that: for the owner, who has just given the account (commands/staging.ts). */
export async function trySignIn(chrome: Chrome, o: PageOptions): Promise<NotIn | null> {
  return await enter(chrome, await openPage(chrome, o), o);
}

export async function photograph(chrome: Chrome, o: PageOptions): Promise<Shot> {
  const page = await openPage(chrome, o);
  const { frames } = page;
  const { account, origin, left } = o;
  const out = await enter(chrome, page, o);
  if (out) return { ...out, none: `${NOT_IN}${out.none}` };
  const not = await goTo(chrome, page, o.path, o);
  if (not) return { none: not };
  await settle(chrome, page, left);
  if (account && (await asksAgain(chrome, { frames, origin, account, left }))) {
    return { none: `${NOT_IN}the page asks for it again, or went on to another address` };
  }
  // From here on no script of the page's writes anything into it.
  for (const session of [frames.page, ...frames.apart.values()]) {
    await chrome.send("Emulation.setScriptExecutionDisabled", { value: true }, session);
  }
  const closed = await empty(chrome, frames, account?.name ?? "");
  if (closed) return { none: closed };
  const before = await against(chrome, page, o);
  if (before) return { none: before };
  const shot = await shoot(chrome, frames.page, o);
  const after = await against(chrome, page, o);
  if (after) return { none: after };
  return page.crashed() ? { none: "the page crashed" } : shot;
}
