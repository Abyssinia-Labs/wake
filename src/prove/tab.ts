// The tab a page of a staging is opened in (page.ts), with Wake's hand on all
// it asks for, its frames and workers included. Each request asks first
// whether its owner still allows it, and only what reads goes out: a GET or
// HEAD, the question Chrome asks before one, and a POST of what signs in.
import { isRecord } from "../contract";
import { type AccessToken, accessHeaders } from "./access";
import type { Account } from "./accounts";
import { type Chrome, NoAnswer, type Said } from "./chrome";
import type { Frames } from "./page-text";
import type { SignIn } from "./staging";

export const WIDE = 1280;
export const HIGH = 800;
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
  /** Signs in first, as the account its owner made for this. */
  account?: Account & SignIn;
  /** Hears that its account is about to be sent, and then that it got in. Throwing at the first holds it back. */
  trying?: (now: boolean) => void;
  /** It is the page without the fix, beside the other: that may have answered anything. */
  older?: boolean;
  /** Hears of each address it asks for, whether it gets there or not. */
  asked?: (origin: string) => void;
  /** Hears of each request that would have changed something, and wasn't sent. */
  unsent?: () => void;
  /** Hears which step went wrong that the picture can do without. */
  note?: (line: string) => void;
};

export type Page = {
  frames: Frames;
  loading: () => Promise<void>;
  /** Until when it may send its own address a POST, to sign in; 0 ends that. */
  sending: (until: number) => void;
  crashed: () => boolean;
  /** What the document it shows was answered with, once it was. */
  status: () => number | null;
  /** A step that failed in a part of the page that is still there, and that Wake's word depends on. */
  unready: () => string | null;
};

export const word = (v: unknown): string => (typeof v === "string" ? v : "");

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
export async function openPage(chrome: Chrome, o: PageOptions): Promise<Page> {
  const { username, password } = new URL(o.proxy);
  const { targetId } = await chrome.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await chrome.send("Target.attachToTarget", { targetId, flatten: true });
  const page = word(sessionId);
  const mine = new Set([page]);
  const apart = new Map<string, string>();
  let loaded = Promise.withResolvers<void>();
  let crashed = false;
  let signsInUntil = 0;
  let status: number | null = null;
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
    // For its sockets, which come through nothing else here, and for how the page was answered.
    const hears = type === "page" ? must : tell;
    rest.push(hears("Network.enable", {}, session));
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
    // By the clock at each one: whatever holds up who closes the window doesn't keep it open.
    const signsIn = Date.now() < signsInUntil && its && asked.method === "POST";
    if (!reads(asked) && !signsIn) {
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
    else if (method === "Network.responseReceived") {
      // A frame has the number of its tab only when it is the page itself.
      const { type, frameId, response } = params;
      if (type !== "Document" || frameId !== targetId || !isRecord(response)) return;
      status = typeof response.status === "number" ? response.status : null;
    } else if (method === "Page.javascriptDialogOpening") {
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
    status = null;
    return loaded.promise;
  };
  const sending = (until: number): void => {
    signsInUntil = until;
  };
  const unready = (): string | null => failed.values().next().value ?? null;
  return {
    ...{ frames: { page, apart }, loading, sending, unready },
    ...{ crashed: () => crashed, status: () => status },
  };
}
