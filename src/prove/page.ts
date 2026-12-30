// One page of a staging, opened in this machine's Chrome and photographed,
// or the reason why there is no picture. Everything it loads goes through
// Wake's proxy, and each request asks first whether its owner still allows
// it: a GET or HEAD, since looking at a page is to change nothing, with the
// question Chrome asks before one, and what signs in alone may be a POST.
// The page is stopped before anything is blanked, so that what was read is
// what the picture shows.
import { isRecord } from "../contract";
import { type AccessToken, type Account, accessHeaders } from "./access";
import { type Chrome, NoAnswer, type Said } from "./chrome";
import { empty, type Frames, read, shows } from "./page-text";
import { hides } from "./scrub";
import { asksAgain, signIn } from "./sign-in";

export const WIDE = 1280;
export const HIGH = 800;
/** What an app takes of one picture, in bytes (contract-prove.ts). */
const MOST_BYTES = 1024 * 1024;
const QUALITIES = [80, 60, 40, 20];
const LOAD_MS = 20_000;
/** A page that asks its backend first shows something else until then. */
const SETTLE_MS = 3_000;
const MOST_SETTLE_MS = 15_000;
const LOOK_MS = 500;
/** Whatever starts beside the page waits until Wake has its hand on it. */
const ATTACH = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };

export type PageOptions = {
  origin: string;
  path: string;
  /** Wake's own way out (staging-proxy.ts), opened for a browser. */
  proxy: string;
  may: () => Promise<boolean>;
  left: () => number;
  access?: AccessToken;
  /** Signs in at `at` first, as the account its owner made for this. */
  account?: Account & { at: string };
  /** Hears of each address it asks for, whether it gets there or not. */
  asked?: (origin: string) => void;
  /** Hears of each request that would have changed something, and wasn't sent. */
  unsent?: () => void;
  /** Hears which step went wrong that the picture can do without. */
  note?: (line: string) => void;
};

type Shot = { jpeg: Uint8Array } | { none: string };
type Page = {
  frames: Frames;
  loading: () => Promise<void>;
  /** Whether it signs in now, and may send its own address a POST for that. */
  sending: (now: boolean) => void;
  crashed: () => boolean;
  /** A step that failed in a part of the page that is still there, and that Wake's word depends on. */
  unready: () => string | null;
};

const word = (v: unknown): string => (typeof v === "string" ? v : "");

const READS = /^(?:GET|HEAD)$/;

/**
 * Whether it only reads, or is the question Chrome asks another host before
 * that. Chrome doesn't call it a preflight here, but no script can set the
 * header it asks with: one that sends an OPTIONS itself has none on it, or
 * Chrome's own, which then asks for OPTIONS.
 */
function reads({ method, headers }: Record<string, unknown>): boolean {
  if (READS.test(word(method))) return true;
  if (method !== "OPTIONS" || !isRecord(headers)) return false;
  const asks = Object.entries(headers).filter(([name]) =>
    /^access-control-request-method$/i.test(name),
  );
  return asks.length === 1 && asks.every(([, what]) => READS.test(word(what)));
}

/** Whether a URL carries `secret`, in any of the ways one is written there. */
function inAddress(url: string, secret: string): boolean {
  const query = new URLSearchParams({ a: secret }).toString().slice(2);
  return [secret, encodeURIComponent(secret), encodeURI(secret), query].some((one) =>
    url.includes(one),
  );
}

/** A tab of its own, with each frame Chrome keeps apart, and Wake's hand on all they ask for. */
async function openPage(chrome: Chrome, o: PageOptions): Promise<Page> {
  const { username, password } = new URL(o.proxy);
  const { targetId } = await chrome.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await chrome.send("Target.attachToTarget", { targetId, flatten: true });
  const page = word(sessionId);
  const mine = new Set([page]);
  const apart = new Map<string, string>();
  let loaded = Promise.withResolvers<void>();
  let crashed = false;
  let signingIn = false;
  const failed = new Map<string, string>();
  const hearOf = (url: unknown): void => {
    const to = URL.parse(word(url));
    if (to && /^(?:https|wss):$/.test(to.protocol)) o.asked?.(`https://${to.host}`);
  };
  // What is refused here belongs to a frame that is gone by now.
  const tell = (method: string, params: Record<string, unknown>, session: string): Promise<void> =>
    chrome.send(method, params, session).then(
      () => undefined,
      (error: unknown) => {
        if (error instanceof NoAnswer) o.note?.(error.message);
      },
    );
  /** The same for what a picture can't do without, unless its part of the page goes meanwhile. */
  const must = (method: string, params: Record<string, unknown>, session: string): Promise<void> =>
    chrome.send(method, params, session).then(
      () => undefined,
      (error: unknown) => {
        const why = error instanceof NoAnswer ? error.message : `Chrome refused ${method}`;
        if (mine.has(session)) failed.set(session, why);
      },
    );
  const ready = async (session: string, type: string): Promise<void> => {
    const document = type === "page" || type === "iframe";
    // A page's own worker has no such hook: what it asks for comes through whatever started it.
    if (type !== "worker") {
      await must("Fetch.enable", { handleAuthRequests: true, patterns: [{}] }, session);
    }
    // Without Wake's hand on what it asks for, it never runs.
    if (failed.has(session)) return;
    // All at once: a worker answers the rest only once it runs, which is the last of them.
    const rest: Promise<void>[] = [];
    if (document) rest.push(must("Page.enable", {}, session), must("DOM.enable", {}, session));
    // For its sockets, which come through nothing else here: only the log needs them.
    rest.push(tell("Network.enable", {}, session));
    rest.push(must("Target.setAutoAttach", ATTACH, session));
    rest.push(tell("Runtime.runIfWaitingForDebugger", {}, session));
    await Promise.all(rest);
  };
  const fail = (requestId: unknown, session: string): Promise<void> =>
    tell("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }, session);
  const paused = async (params: Said["params"], session: string): Promise<void> => {
    const { requestId, request } = params;
    if (!(await o.may().catch(() => false))) return await fail(requestId, session);
    const asked = isRecord(request) ? request : {};
    const its = URL.parse(word(asked.url))?.origin === o.origin;
    if (!reads(asked) && !(signingIn && its && asked.method === "POST")) {
      o.unsent?.();
      return await fail(requestId, session);
    }
    hearOf(asked.url);
    // A form without its script would send the password as part of the address.
    if (o.account && inAddress(word(asked.url), o.account.password)) {
      return await fail(requestId, session);
    }
    // The token is its address's alone, and a redirect comes through here again.
    if (!o.access || !its) {
      return await tell("Fetch.continueRequest", { requestId }, session);
    }
    const all = { ...(isRecord(asked.headers) ? asked.headers : {}), ...accessHeaders(o.access) };
    const headers = Object.entries(all).map(([name, value]) => ({ name, value: String(value) }));
    await tell("Fetch.continueRequest", { requestId, headers }, session);
  };
  const attached = async (params: Said["params"], session: string | undefined): Promise<void> => {
    const info = isRecord(params.targetInfo) ? params.targetInfo : {};
    if (!(session ? mine.has(session) : info.type === "shared_worker")) return;
    const its = word(params.sessionId);
    mine.add(its);
    if (info.type === "iframe") apart.set(word(info.targetId), its);
    await ready(its, word(info.type));
  };
  const detached = (its: string): void => {
    mine.delete(its);
    failed.delete(its);
    for (const [frame, one] of apart) if (one === its) apart.delete(frame);
  };
  const hear = async ({ method, params, session }: Said): Promise<void> => {
    if (method === "Target.attachedToTarget") return await attached(params, session);
    if (method === "Target.detachedFromTarget") return detached(word(params.sessionId));
    if (session === undefined || !mine.has(session)) return;
    if (method === "Fetch.authRequired") {
      const { requestId, authChallenge } = params;
      // The proxy's word alone. A site that asks for a sign-in gets none.
      const proxy = isRecord(authChallenge) && authChallenge.source === "Proxy";
      const answer = proxy
        ? { response: "ProvideCredentials", username, password }
        : { response: "CancelAuth" };
      await tell("Fetch.continueWithAuth", { requestId, authChallengeResponse: answer }, session);
    } else if (method === "Fetch.requestPaused") await paused(params, session);
    else if (method === "Network.webSocketCreated") hearOf(params.url);
    else if (method === "Page.javascriptDialogOpening") {
      await tell("Page.handleJavaScriptDialog", { accept: false }, session);
    } else if (method === "Page.loadEventFired" && session === page) loaded.resolve();
    else if (method === "Inspector.targetCrashed") {
      // A shared worker that ends, as one without its file does, says the same.
      crashed ||= session === page || [...apart.values()].includes(session);
    }
  };
  chrome.on((said) => void hear(said));
  await chrome.send("Browser.setDownloadBehavior", { behavior: "deny" });
  // No page's own, so Chrome tells of it here alone. One Chrome is for one page.
  const workers = { ...ATTACH, filter: [{ type: "shared_worker" }] };
  await chrome.send("Target.setAutoAttach", workers);
  await ready(page, "page");
  // Tells of a crash.
  await must("Inspector.enable", {}, page);
  const size = { width: WIDE, height: HIGH, deviceScaleFactor: 1, mobile: false };
  await chrome.send("Emulation.setDeviceMetricsOverride", size, page);
  const loading = (): Promise<void> => {
    loaded = Promise.withResolvers<void>();
    return loaded.promise;
  };
  const sending = (now: boolean): void => {
    signingIn = now;
  };
  const unready = (): string | null => failed.values().next().value ?? null;
  return { frames: { page, apart }, loading, sending, crashed: () => crashed, unready };
}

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

/** Why what is on the page now may not be photographed, or null. */
async function against(chrome: Chrome, page: Page, o: PageOptions): Promise<string | null> {
  const unready = page.unready();
  if (unready) return unready;
  const { frameTree } = await chrome.send("Page.getFrameTree", {}, page.frames.page);
  const frame = isRecord(frameTree) && isRecord(frameTree.frame) ? frameTree.frame : {};
  if (URL.parse(word(frame.url))?.origin !== o.origin) return "the page went on to another address";
  const now = await read(chrome, page.frames);
  if ("none" in now) return now.none;
  const all = now.lines.join("\n");
  const own = o.access ? [o.access.id, o.access.secret] : [];
  if (own.some((one) => shows(now.lines, one))) return "the page shows Wake's own service token";
  const { account } = o;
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
async function enter(chrome: Chrome, page: Page, o: PageOptions): Promise<string | null> {
  const { account } = o;
  if (!account) return null;
  const { origin, left } = o;
  return (
    (await goTo(chrome, page, account.at, o)) ??
    page.unready() ??
    (await signIn(chrome, { page: page.frames.page, origin, account, left, sending: page.sending }))
  );
}

/** Only that: for the owner, who has just given the account (commands/staging.ts). */
export async function trySignIn(chrome: Chrome, o: PageOptions): Promise<string | null> {
  return await enter(chrome, await openPage(chrome, o), o);
}

export async function photograph(chrome: Chrome, o: PageOptions): Promise<Shot> {
  const page = await openPage(chrome, o);
  const { frames } = page;
  const { account, origin, left } = o;
  const not = (await enter(chrome, page, o)) ?? (await goTo(chrome, page, o.path, o));
  if (not) return { none: not };
  await settle(chrome, page, left);
  if (account && (await asksAgain(chrome, { page: frames.page, origin, account, left }))) {
    return { none: "the page asks for a sign-in again, or went on to another address" };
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
