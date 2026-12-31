// What sets incidents apart (the spec's "Incidents"): which kinds they are,
// what each must name, and what counts as a check's answer. The same rules
// as `@abyssinia-labs/wake-server`'s.

/** The kinds that start with nobody pressing anything: a fix, and a check of one. */
export const INCIDENT_KINDS = ["incident", "incident-check"] as const;
/** Any other kind that begins so is kept for a later spec: Wake refuses it. */
const RESERVED = /^incident(?![a-z])/;
/** A whole commit id, SHA-1 or SHA-256, in lower case. */
const COMMIT = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
const TOOL = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_TOOLS = 16;

export type IncidentShape = {
  kind: string;
  repo?: string;
  branch?: string;
  /** Where a fix starts (the version that broke), or the commit a check reads. */
  commit?: string;
  /** A check's: the version that broke, which its commit is compared with. */
  base?: string;
  /** A check's: where to replay the failure, through the app's tools. */
  staging?: string;
  /** A check's: the app's own tools it may call; none when absent. */
  tools?: string[];
};

/** What a summons keeps of it, beside its repository and branch. */
export type IncidentInfo = { commit: string; base?: string; staging?: string; tools?: string[] };

/** Whether a summons that is asked for is to be one. For a row, ask `hasIncident`. */
export function isIncident(kind: string): boolean {
  return INCIDENT_KINDS.some((one) => one === kind);
}

/**
 * Whether a kept summons is one: by what is kept of it, never by its kind
 * alone. Before 0.6.0 an app could call any work of its own `incident`.
 */
export function hasIncident(row: { incident?: IncidentInfo }): boolean {
  return row.incident !== undefined;
}

/** The first field of an incident's the spec refuses, or null; a field of an incident's on anything else is one. */
export function badIncident(s: IncidentShape, isUrl: (text: string) => boolean): string | null {
  if (!isIncident(s.kind)) {
    if (RESERVED.test(s.kind)) return "kind";
    const stray = (["commit", "base", "staging", "tools"] as const).find(
      (one) => s[one] !== undefined,
    );
    return stray ? `${stray} is an incident's` : null;
  }
  const check = s.kind === "incident-check";
  if (s.repo === undefined) return "repo";
  if (s.commit === undefined || !COMMIT.test(s.commit)) return "commit";
  if (check !== (s.branch === undefined)) return check ? "a check has no branch" : "branch";
  if (!check) {
    const stray = (["base", "staging", "tools"] as const).find((one) => s[one] !== undefined);
    return stray ? `${stray} is a check's` : null;
  }
  if (s.base === undefined || !COMMIT.test(s.base) || s.base === s.commit) return "base";
  if (s.tools !== undefined) {
    const { tools } = s;
    if (tools.length === 0 || tools.length > MAX_TOOLS || !tools.every((one) => TOOL.test(one))) {
      return "tools";
    }
  }
  // A check has no network of its own: only a tool of the app's reaches staging.
  if (s.staging !== undefined && !(isUrl(s.staging) && s.tools)) return "staging";
  return null;
}

/** What is kept of it; undefined for any other summons. */
export function incidentInfo(s: IncidentShape): IncidentInfo | undefined {
  if (!isIncident(s.kind) || s.commit === undefined) return undefined;
  return {
    commit: s.commit,
    ...(s.base === undefined ? {} : { base: s.base }),
    ...(s.staging === undefined ? {} : { staging: s.staging }),
    ...(s.tools === undefined ? {} : { tools: s.tools }),
  };
}

export const NO_ANSWER = "The check ended without a yes or a no for its commit.";

/**
 * A check's answer, whole and as it was sent: yes or no, the commit, that
 * it rests on no evidence, and why, on one line with nothing invisible. `evidence=none` is all there is so far:
 * what a machine proved itself will say otherwise, and is refused until
 * this knows how to read it.
 */
const ANSWER =
  /^(?:yes|no) ([0-9a-f]{40}|[0-9a-f]{64}) evidence=none: [^\s\p{Cc}\p{Cf}][^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u;

/**
 * How a run's finish ends its summons, from the reason as it was sent. A
 * check is done only with a yes or a no for the very commit it was asked
 * about; done with anything else, it failed, so nothing but an answer is
 * ever read as one.
 */
export function outcomeOf(
  row: { kind: string; incident?: IncidentInfo },
  outcome: "done" | "failed",
  reason: string | undefined,
): { outcome: "done" | "failed"; reason?: string } {
  if (row.incident && row.kind === "incident-check" && outcome === "done") {
    const commit = (reason ?? "").match(ANSWER)?.[1];
    if (commit === undefined || commit !== row.incident.commit) {
      return { outcome: "failed", reason: NO_ANSWER };
    }
  }
  return { outcome, ...(reason ? { reason } : {}) };
}
