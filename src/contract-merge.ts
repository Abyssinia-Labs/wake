// The fixes that are live and wait to be merged (the spec's "What Wake
// merges"): `wake:toMerge` and `wake:merged`, optional as `wake:prove` is.
// The app says which; whether one may be merged is Wake's own to decide,
// from what GitHub says (merge/judge.ts).
import { makeFunctionReference } from "convex/server";
import { ContractError, isBranch, isCommit, isId, isRecord, isRepo } from "./contract";

/** A fix its owner approved, live now: the pull request to merge, at exactly `head`. */
export type LiveFix = {
  id: string;
  repo: string;
  pull: number;
  /** The whole id of the commit that is live. */
  head: string;
  /** The fix's own branch, and the default branch it goes into. */
  branch: string;
  base: string;
  /**
   * A dependency update instead, which nobody approved and that isn't live:
   * Wake merges it only when the change itself says that it is safe
   * (merge/updates.ts), and where this machine's owner allowed that apart.
   */
  rule?: "update";
};

/** Why one wasn't merged; `wordsOf` (merge/shown.ts) has each in words. */
export const NOT_MERGED = [
  ...(["head", "conflict", "checks", "closed", "rights", "branch"] as const),
  // Of an update alone.
  ...(["diff", "major", "behind"] as const),
] as const;
export type NotMerged = (typeof NOT_MERGED)[number];
/** `commit` is what the default branch got. */
export type MergeOutcome = { merged: true; commit: string } | { merged: false; why: NotMerged };

/** At most this many are read from a list: an app has a few at once. */
export const MOST_FIXES = 20;

/** What a report says it is about: an app may list another pull request or commit under the same id by now. */
export type Named = Pick<LiveFix, "id" | "pull" | "head">;

export const toMergeRef = makeFunctionReference<"query", { key: string }, unknown>("wake:toMerge");
export const mergedRef = makeFunctionReference<
  "mutation",
  { key: string; outcome: MergeOutcome } & Named,
  unknown
>("wake:merged");

const FIX_BRANCH = /^[a-z0-9][a-z0-9-]*-incident-fix-[1-9][0-9]{0,2}$/;

/** A branch named as an incident's fix (the spec): the only one a fix is merged from, and never an update. */
export function isFixBranch(v: unknown): v is string {
  return isBranch(v) && FIX_BRANCH.test(v);
}

function asLiveFix(v: unknown): LiveFix | null {
  if (!isRecord(v) || !isId(v.id) || !isRepo(v.repo) || !isCommit(v.head)) return null;
  if (typeof v.pull !== "number" || !Number.isSafeInteger(v.pull) || v.pull < 1) return null;
  // Any branch is read: one that is no fix's is answered so, not left waiting (judge.ts).
  if (!isBranch(v.branch) || !isBranch(v.base)) return null;
  // Another kind, from an app that is newer than this Wake: never taken for a fix.
  if (v.rule !== undefined && v.rule !== "update") return null;
  const rule = v.rule === "update" ? { rule: "update" as const } : {};
  const { id, repo, pull, head, branch, base } = v;
  return { id, repo: repo.toLowerCase(), pull, head, branch, base, ...rule };
}

/** The fixes Wake can read, and how many it can't. */
export function asLiveFixes(v: unknown): { fixes: LiveFix[]; rejected: number } {
  if (!Array.isArray(v)) throw new ContractError("wake:toMerge");
  const listed = v.slice(0, MOST_FIXES);
  const fixes = listed.map(asLiveFix).filter((one): one is LiveFix => one !== null);
  return { fixes, rejected: listed.length - fixes.length };
}

/** Whether the app kept the outcome. */
export function asKept(v: unknown): boolean {
  if (isRecord(v) && typeof v.taken === "boolean") return v.taken;
  throw new ContractError("wake:merged");
}
