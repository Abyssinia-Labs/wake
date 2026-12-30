// What a summons may hold, word for word the spec's tables (docs/spec/
// wake-v1.md): Wake skips a summons that breaks one, so the component
// refuses to make it rather than let a host write rows nobody can run.
import { ConvexError, v } from "convex/values";

export const APP = /^[a-z0-9][a-z0-9-]{0,39}$/;
const KIND = /^[a-z][a-z_-]{0,31}$/;
const LABEL = /^[^\p{Cc}\p{Cf}]{1,64}$/u;
const REPO = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.][A-Za-z0-9_.-]*$/;
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
/** A whole commit id, SHA-1 or SHA-256, in lower case. */
const COMMIT = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/;
export const MAX_PROMPT = 64 * 1024;

function isUrl(text: string): boolean {
  if (text.length > 2048) return false;
  try {
    const url = new URL(text);
    if (url.username || url.password) return false;
    return url.protocol === "https:" || (url.protocol === "http:" && LOCAL.test(url.hostname));
  } catch {
    return false;
  }
}

export function isBranch(text: string): boolean {
  return (
    text.length <= 200 &&
    BRANCH.test(text) &&
    !text.includes("..") &&
    !text.includes("//") &&
    !text.endsWith("/") &&
    // Wake drops these: a ref path, HEAD, or a part git hides or locks.
    !/^refs\//i.test(text) &&
    text.toUpperCase() !== "HEAD" &&
    text.split("/").every((part) => !part.startsWith(".") && !part.endsWith(".lock"))
  );
}

export type SummonsShape = {
  askerName?: string;
  kind: string;
  target: { kind: string; ref: string; url: string };
  repo?: string;
  branch?: string;
  commit?: string;
  prompt: string;
};

/** Throws `ConvexError("INVALID_SUMMONS: <field>")` for the first field the spec refuses. */
export function checkSummons(s: SummonsShape): void {
  const bad = (field: string): never => {
    throw new ConvexError(`INVALID_SUMMONS: ${field}`);
  };
  if (s.askerName !== undefined && !LABEL.test(s.askerName)) bad("askerName");
  if (!KIND.test(s.kind)) bad("kind");
  if (!KIND.test(s.target.kind)) bad("target.kind");
  if (!LABEL.test(s.target.ref)) bad("target.ref");
  if (!isUrl(s.target.url)) bad("target.url");
  // An incident names the commit its fix starts from; its check has that and
  // no branch, so a Wake from before checks doesn't run it as work on one.
  const incident = s.kind === "incident" || s.kind === "incident-check";
  if (incident) {
    if (s.repo === undefined) bad("repo");
    if (s.commit === undefined || !COMMIT.test(s.commit)) bad("commit");
  } else if (s.commit !== undefined) {
    bad("commit is an incident's");
  }
  if (s.kind === "incident-check") {
    if (s.branch !== undefined) bad("a check has no branch");
  } else if ((s.repo === undefined) !== (s.branch === undefined)) {
    bad("repo and branch come together");
  }
  if (s.repo !== undefined && (!REPO.test(s.repo) || s.repo.includes(".."))) bad("repo");
  if (s.branch !== undefined && !isBranch(s.branch)) bad("branch");
  if (s.prompt.trim() === "" || s.prompt.length > MAX_PROMPT) bad("prompt");
}

/**
 * `wake:finish`'s reason as people read it in the host: format characters
 * out, control characters but a newline or a tab made spaces, 300 at most.
 */
export function cleanReason(text: string): string {
  return text
    .replace(/\p{Cf}/gu, "")
    .replace(/[^\P{Cc}\n\t]/gu, " ")
    .slice(0, 300);
}

const AGENT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MACHINE_PLATFORM = /^[a-z][a-z0-9_-]{0,39}$/;

/** What Wake sends as a machine's platform (`darwin`, `linux`): `wake:places` answers it. */
export function isPlatform(text: string): boolean {
  return MACHINE_PLATFORM.test(text);
}

/**
 * A code is made only for an agent Wake can pair with: the pairing answer's
 * `agent.id` and `agent.name` rules. Thrown before anything is stored, so a
 * bad name doesn't spend a code and leave a place Wake refused.
 */
export function checkCodeFor(o: { agent: string; agentName: string }): void {
  if (!AGENT_ID.test(o.agent)) throw new ConvexError("INVALID_CODE: agent");
  if (!LABEL.test(o.agentName)) throw new ConvexError("INVALID_CODE: agentName");
}

const RUN_NAME = /^[a-z]{1,16}-[a-z]{1,16}$/;
const SESSION = /^[A-Za-z0-9_-]{1,128}$/;

/** `wake:started`'s rules: a call that breaks one is ignored, not stored. */
export function isRunReport(r: { name: string; session?: string }): boolean {
  return RUN_NAME.test(r.name) && (r.session === undefined || SESSION.test(r.session));
}

// The watch calls (the spec's "Devices that watch"): what a device may send.
// A call that breaks a rule is an invalid body; nothing of it is kept.

/** What a device is, for its owner's list: it watches and answers, and never claims. */
export const PLATFORMS = ["ios", "darwin", "web"] as const;
/** A device's name: shown in the app's list of them, so no control characters. */
const NAME = /^[^\p{Cc}\p{Cf}]{1,100}$/u;

/**
 * A machine's name as a device shows it (`wake:runs`, `wake:places`). Wake
 * pairs with the host's own name for itself, so a control character is
 * taken out rather than refused; empty after that, it is "A machine".
 */
export function cleanName(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}]/gu, "").trim() || "A machine";
}

/** `POST /wake/v1/watch`'s `device`. */
export function isDevice(d: { name: string; platform: string }): boolean {
  return NAME.test(d.name) && PLATFORMS.some((one) => one === d.platform);
}

/** What a watch call answers, or throws, where the agent's plan has no devices. */
export const NOT_IN_PLAN = "not-in-plan";
/** `wake:watching`'s `devices` and `alerts`: what the host's plan for an agent includes. */
export type Inclusion = "included" | typeof NOT_IN_PLAN;

export const ALERT_KINDS = ["ask", "waiting", "started", "done", "failed"] as const;
const PUSH_TOKEN = /^[0-9A-Fa-f]{16,512}$/;
const BASE64URL = /^[A-Za-z0-9_-]{16,256}$/;

/**
 * `wake:push`'s arguments as they arrive, beside the key: plain strings, so
 * a kind or an environment the spec doesn't know is `INVALID_BODY` from
 * `isPush`, not a validator's error.
 */
export const pushArgs = {
  kinds: v.array(v.string()),
  apns: v.optional(v.object({ token: v.string(), environment: v.string() })),
  liveActivity: v.optional(v.object({ pushToStartToken: v.string() })),
  webPush: v.optional(
    v.object({ endpoint: v.string(), keys: v.object({ p256dh: v.string(), auth: v.string() }) }),
  ),
};

export type PushShape = {
  kinds: string[];
  apns?: { token: string; environment: string };
  liveActivity?: { pushToStartToken: string };
  webPush?: { endpoint: string; keys: { p256dh: string; auth: string } };
};

/** An APNs token, a Live Activity's start token or its own (`wake:activity`): hex. */
export function isPushToken(text: string): boolean {
  return PUSH_TOKEN.test(text);
}

/**
 * The browsers' push services, and their subdomains: the host's server
 * posts to the endpoint, so a device must not be able to name any other
 * address (one inside the host's network, say).
 */
export const WEB_PUSH_HOSTS = [
  "fcm.googleapis.com",
  "push.services.mozilla.com",
  "push.apple.com",
  "notify.windows.com",
] as const;

function isPushHost(host: string): boolean {
  return WEB_PUSH_HOSTS.some((one) => host === one || host.endsWith(`.${one}`));
}

// https only, with no exception for this machine as a summons's URL has.
export function isWebPush(w: NonNullable<PushShape["webPush"]>): boolean {
  if (!BASE64URL.test(w.keys.p256dh) || !BASE64URL.test(w.keys.auth)) return false;
  if (w.endpoint.length > 2048) return false;
  try {
    const url = new URL(w.endpoint);
    return url.protocol === "https:" && !url.username && !url.password && isPushHost(url.hostname);
  } catch {
    return false;
  }
}

/** `wake:push`'s rules for a device on `platform`: one way to reach it, the one its platform has. */
export function isPush(p: PushShape, platform: string): boolean {
  const known = p.kinds.every((kind) => ALERT_KINDS.some((one) => one === kind));
  if (!known || new Set(p.kinds).size !== p.kinds.length) return false;
  if (platform === "web") {
    return !p.apns && !p.liveActivity && p.webPush !== undefined && isWebPush(p.webPush);
  }
  if (platform !== "ios" && platform !== "darwin") return false;
  if (p.webPush || !p.apns || !isPushToken(p.apns.token)) return false;
  if (p.apns.environment !== "production" && p.apns.environment !== "development") return false;
  return !p.liveActivity || isPushToken(p.liveActivity.pushToStartToken);
}
