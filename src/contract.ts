// wake/v1, as the Wake pattern defines it (docs/product/wake-pattern.md in
// each app). Wake imports no app's code, so this file is the whole of what
// it knows about them: every answer arrives as `unknown` and is narrowed
// here before anything else reads it.
import { makeFunctionReference } from "convex/server";

export const CONTRACT = "wake/v1";

/** How Wake reaches an app's summonses (the spec's Discovery): Convex functions, or HTTP routes. */
export const TRANSPORTS = ["convex", "http"] as const;
export type Transport = (typeof TRANSPORTS)[number];
export type Discovery =
  | { version: typeof CONTRACT; transport: "convex"; convexUrl: string; httpBase: string }
  | { version: typeof CONTRACT; transport: "http"; httpBase: string };
/** The agent tools Wake can start; the pairing names which one paired (GAT-68). */
export const AGENT_TOOLS = ["claude", "codex", "cursor"] as const;
export type AgentTool = (typeof AGENT_TOOLS)[number];
export type Agent = { id: string; name: string; tool?: AgentTool };
export type Paired = { placeKey: string; app: string; agent: Agent };
export type Target = { kind: string; ref: string; url: string };
/** A summons carries no text (the pattern's second principle). */
export type Summons = {
  id: string;
  app: string;
  kind: string;
  target: Target;
  repo?: string;
  branch?: string;
  /** An incident's commit: where its fix starts, or what its check reads (the spec's "Incidents"). */
  commit?: string;
  /** A check's: the version that broke, where to replay it, and the app's tools it may call. */
  base?: string;
  staging?: string;
  tools?: string[];
  at: number;
};
export type Run = { prompt: string };
export type Claim = { claimed: true; run: Run } | { claimed: false };
export type Outcome = { id: string; outcome: "done" | "failed"; reason?: string };
/** What `wake:started` tells the app: the run's name, its tool, its session when known. */
export type RunReport = { name: string; tool: AgentTool; session?: string };

// Each takes the place key as an argument: it is the whole credential, and
// nobody signs in (the pattern's contract, as amended on 2026-10-08).
export const pendingRef = makeFunctionReference<"query", { key: string }, unknown>("wake:pending");
export const claimRef = makeFunctionReference<"mutation", { key: string; id: string }, unknown>(
  "wake:claim",
);
export const finishRef = makeFunctionReference<"mutation", Outcome & { key: string }, unknown>(
  "wake:finish",
);
/** Optional in wake/v1: an app that doesn't serve it hears of a run from the agent instead. */
export const startedRef = makeFunctionReference<
  "mutation",
  { key: string; id: string; run: RunReport },
  unknown
>("wake:started");
/** Optional too: that a claimed run waits on its owner, with no word of what it asks. */
export const waitingRef = makeFunctionReference<
  "mutation",
  { key: string; id: string; waiting: boolean },
  unknown
>("wake:waiting");

// Incidents have a list and a claim of their own (the spec's "Incidents"),
// so a Wake that doesn't know to ask its owner's consent is never shown one.
export const incidentsRef = makeFunctionReference<"query", { key: string }, unknown>(
  "wake:incidents",
);
export const claimIncidentRef = makeFunctionReference<
  "mutation",
  { key: string; id: string },
  unknown
>("wake:claimIncident");
/** Says that this place's Wake takes them: until one does, the app can't summon for an incident. */
export const takesIncidentsRef = makeFunctionReference<"mutation", { key: string }, unknown>(
  "wake:takesIncidents",
);

/** What a wake:* function throws for a key that no longer opens anything. */
export const UNPAIRED = "UNPAIRED";

export class ContractError extends Error {
  constructor(what: string, detail?: string) {
    super(`The app's answer for ${what} is not ${CONTRACT}${detail ? `: ${detail}` : "."}`);
    this.name = "ContractError";
  }
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isText(v: unknown): v is string {
  return typeof v === "string" && v.length > 0;
}

// Every value from an app is bounded and has a known shape: each ends up in a
// path, a tool name, a command line, a log line or a terminal (the security
// pass, 2026-10-08).
/** An app's name: a folder name and an MCP server name, so nothing else. */
const APP = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** Ids are the app's own (Convex ids today): short, no punctuation. */
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const KIND = /^[a-z][a-z_-]{0,31}$/;
/** Shown in a terminal: no control characters, no escapes. */
const LABEL = /^[^\p{Cc}\p{Cf}]{1,64}$/u;
const KEY = /^[\x21-\x7e]{16,512}$/;
/** The run's prompt is pasted into an agent: generous, but bounded. */
export const MAX_PROMPT = 64 * 1024;

export function isAppName(v: unknown): v is string {
  return typeof v === "string" && APP.test(v);
}

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])$/;

/** https, or http only for a dev server on this machine; anything else is refused. */
export function isAppUrl(v: unknown, schemes = ["https:"]): v is string {
  // The URL is checked parsed but used as written, in a prompt pasted into a
  // terminal: no control, format or space characters (the PR 68 review, C6).
  if (typeof v !== "string" || v.length > 2048 || /[\p{Cc}\p{Cf}\s]/u.test(v)) return false;
  try {
    const url = new URL(v);
    if (url.username || url.password) return false;
    return (
      schemes.includes(url.protocol) || (url.protocol === "http:" && LOCAL_HOST.test(url.hostname))
    );
  } catch {
    return false;
  }
}

// Both end up as arguments to git, so neither may look like an option or
// climb out of a folder.
// GitHub owners start with a letter or digit; names may start with a dot (.github).
const REPO = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.][A-Za-z0-9_.-]*$/;
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

export function isRepo(v: unknown): v is string {
  return typeof v === "string" && REPO.test(v) && !v.includes("..");
}

export function isBranch(v: unknown): v is string {
  return (
    typeof v === "string" &&
    v.length <= 200 &&
    BRANCH.test(v) &&
    !v.includes("..") &&
    !v.includes("//") &&
    !v.endsWith("/") &&
    // A branch's short name only: `refs/heads/x` and `HEAD` name something
    // else to git, and a component git refuses (`.x`, `x.lock`) is refused
    // here too (the 2026-12-03 review, C5; git check-ref-format's rules).
    !/^refs\//i.test(v) &&
    v.toUpperCase() !== "HEAD" &&
    v.split("/").every((part) => !part.startsWith(".") && !part.endsWith(".lock"))
  );
}

/**
 * The kinds that start by themselves when something breaks (the spec's
 * "Incidents"): one agent fixes, another checks. Any other kind that begins
 * so is a later spec's, and is refused rather than run as an ordinary one.
 */
export const INCIDENT = "incident";
export const INCIDENT_CHECK = "incident-check";

export function isIncidentKind(kind: string): boolean {
  return /^incident(?![a-z])/.test(kind);
}

/** A whole commit id, SHA-1 or SHA-256: a short one or a branch's name can come to mean another. */
export function isCommit(v: unknown): v is string {
  return typeof v === "string" && /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(v);
}

/** Tools by their own names: no pattern, nothing that could be read as another setting. */
function isTools(v: unknown): v is string[] {
  const named = (one: unknown): boolean =>
    typeof one === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(one);
  return Array.isArray(v) && v.length > 0 && v.length <= 16 && v.every(named);
}

export function asDiscovery(v: unknown): Discovery {
  if (!isRecord(v)) throw new ContractError("discovery");
  if (v.version !== CONTRACT) {
    const theirs = typeof v.version === "string" ? v.version : "an unknown version";
    throw new ContractError("discovery", `it speaks ${theirs}; update Wake`);
  }
  const transport = v.transport ?? "convex";
  if (!TRANSPORTS.some((one) => one === transport)) {
    const named = typeof transport === "string" ? transport.slice(0, 40) : "an unknown one";
    throw new ContractError("discovery", `it is reached over ${named}; update Wake`);
  }
  // The pair code, the place key and every summons travel over these.
  if (!isAppUrl(v.httpBase)) throw new ContractError("discovery", "its URLs must be https");
  if (transport === "http") return { version: CONTRACT, transport: "http", httpBase: v.httpBase };
  if (!isAppUrl(v.convexUrl)) throw new ContractError("discovery", "its URLs must be https");
  return { version: CONTRACT, transport: "convex", convexUrl: v.convexUrl, httpBase: v.httpBase };
}

/** The agent a pairing (or a watch key) is for; a tool Wake doesn't know is left out. */
export function asAgent(v: unknown): Agent | null {
  if (!isRecord(v) || !isId(v.id) || !isLabel(v.name)) return null;
  const known = AGENT_TOOLS.find((one) => one === v.tool);
  return { id: v.id, name: v.name, ...(known ? { tool: known } : {}) };
}

export function asPaired(v: unknown): Paired {
  const agent = isRecord(v) ? asAgent(v.agent) : null;
  if (isRecord(v) && isKey(v.placeKey) && isAppName(v.app) && agent) {
    return { placeKey: v.placeKey, app: v.app, agent };
  }
  throw new ContractError("pairing");
}

export function isId(v: unknown): v is string {
  return typeof v === "string" && ID.test(v);
}
export function isLabel(v: unknown): v is string {
  return typeof v === "string" && LABEL.test(v);
}
export function isKey(v: unknown): v is string {
  return typeof v === "string" && KEY.test(v);
}
function isKind(v: unknown): v is string {
  return typeof v === "string" && KIND.test(v);
}

/** One summons of `wake:pending` (and the pending fields of `wake:runs`), or null. */
export function asSummons(v: unknown): Summons | null {
  if (!isRecord(v) || !isId(v.id) || !isAppName(v.app) || !isKind(v.kind)) return null;
  if (typeof v.at !== "number" || !isRecord(v.target)) return null;
  const { kind, ref, url } = v.target;
  // The pattern leaves a ref's shape to the app (GAT-70, a page's title): a label.
  if (!isKind(kind) || !isLabel(ref) || !isAppUrl(url)) return null;
  const summons: Summons = {
    id: v.id,
    app: v.app,
    kind: v.kind,
    target: { kind, ref, url },
    at: v.at,
  };
  if (v.kind === INCIDENT_CHECK) {
    // A check reads one commit and has no branch: a Wake from before checks
    // drops it for that, rather than run it as work on the branch.
    if (v.repo !== undefined && !isRepo(v.repo)) return null;
    if (v.repo !== undefined) summons.repo = v.repo;
  } else if (v.repo !== undefined || v.branch !== undefined) {
    // A repository and a branch come as a pair or not at all.
    if (!isRepo(v.repo) || !isBranch(v.branch)) return null;
    summons.repo = v.repo;
    summons.branch = v.branch;
  }
  if (!isIncidentKind(v.kind)) return summons;
  // A commit is left out when it isn't one, so the run is refused with a
  // reason the app shows (incidents.ts).
  if (isCommit(v.commit)) summons.commit = v.commit;
  if (isCommit(v.base)) summons.base = v.base;
  // Both end up in what a check is told and may do: a wrong one, and it is no summons.
  if (v.staging !== undefined) {
    if (!isAppUrl(v.staging)) return null;
    summons.staging = v.staging;
  }
  if (v.tools !== undefined) {
    if (!isTools(v.tools)) return null;
    summons.tools = v.tools;
  }
  return summons;
}

/** The valid summonses, and how many were not, so the listener can say so. */
export function asSummonses(v: unknown): { summonses: Summons[]; rejected: number } {
  if (!Array.isArray(v)) throw new ContractError("wake:pending");
  const summonses: Summons[] = [];
  for (const item of v) {
    const summons = asSummons(item);
    if (summons) summonses.push(summons);
  }
  return { summonses, rejected: v.length - summonses.length };
}

/**
 * The prompt with no control or format characters but newlines and tabs.
 * It is pasted into a terminal in herdr, where an escape or the end of a
 * bracketed paste would become keys typed (the 2026-12-03 review, C6), and
 * a right-to-left override would show the person text other than it is.
 */
export function plainText(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}]/gu, (c) => (c === "\n" || c === "\t" ? c : ""));
}

export function asClaim(v: unknown): Claim {
  if (isRecord(v) && v.claimed === false) return { claimed: false };
  if (
    isRecord(v) &&
    v.claimed === true &&
    isRecord(v.run) &&
    isText(v.run.prompt) &&
    v.run.prompt.length <= MAX_PROMPT
  ) {
    return { claimed: true, run: { prompt: plainText(v.run.prompt) } };
  }
  throw new ContractError("wake:claim");
}
