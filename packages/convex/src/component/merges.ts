// The live fixes a machine may merge (the spec's "What Wake merges"): what
// `wake:toMerge` and `wake:merged` need of the component, which is whose
// place a key is. The host lists its own fixes and keeps what became of
// them (client `exposeMerges`). The same rules as `@abyssinia-labs/wake-server`'s.
import { v } from "convex/values";
import { query } from "./_generated/server.js";
import { placeOf } from "./wire.js";

/** A fix its owner approved, live now: its pull request is to be merged at exactly `head`. */
export type LiveFix = {
  id: string;
  /** `owner/name` on GitHub, and the pull request's number. */
  repo: string;
  pull: number;
  /** The whole id of the commit that is live. */
  head: string;
  /** The fix's own branch, `<name>-incident-fix-<n>`, and the default branch it goes into. */
  branch: string;
  base: string;
  /**
   * A dependency update instead (the spec's "Updates"): nobody approved it, so
   * Wake reads the change itself and merges only a safe one, where the
   * machine's owner allowed that apart. Its branch is named any other way.
   */
  rule?: "update";
};

const WHYS = [
  ...(["head", "conflict", "checks", "closed", "rights", "branch"] as const),
  // Of an update alone.
  ...(["diff", "major", "behind"] as const),
] as const;
/** Why Wake didn't merge one; the spec has each. */
export type NotMerged = (typeof WHYS)[number];
/** `commit` is what the default branch got. */
export type MergeOutcome = { merged: true; commit: string } | { merged: false; why: NotMerged };

/** `wake:merged`'s outcome as a table's validator, for the host's own record. */
export const mergeOutcome = v.union(
  v.object({ merged: v.literal(true), commit: v.string() }),
  v.object({
    merged: v.literal(false),
    why: v.union(...WHYS.map((why) => v.literal(why))),
  }),
);

const COMMIT = /^([0-9a-f]{40}|[0-9a-f]{64})$/;

/** An outcome as it was sent, once all of it is as the spec has it; null for anything else. */
function readOutcome(sent: unknown): MergeOutcome | null {
  if (typeof sent !== "object" || sent === null || Array.isArray(sent)) return null;
  const { merged, commit, why, ...rest } = sent as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return null;
  if (merged === true && why === undefined && typeof commit === "string" && COMMIT.test(commit)) {
    return { merged, commit };
  }
  const known = WHYS.find((one) => one === why);
  return merged === false && commit === undefined && known ? { merged, why: known } : null;
}

/** What Wake says of one fix. It is about that `pull` at that `head`, whatever the id stands for by now. */
export type MergeReport = { id: string; pull: number; head: string; outcome: MergeOutcome };

/** A report as it was sent, once all of it is as the spec has it; null for anything else. */
export function readReport(id: string, sent: Record<string, unknown>): MergeReport | null {
  const { pull, head } = sent;
  const outcome = readOutcome(sent.outcome);
  if (!outcome || typeof head !== "string" || !COMMIT.test(head)) return null;
  if (typeof pull !== "number" || !Number.isSafeInteger(pull) || pull < 1) return null;
  return { id, pull, head, outcome };
}

/**
 * How much an outcome counts: 0 is none yet, 1 is `rights`, 2 any other
 * reason, 3 `merged`. One takes the place of any that counts less: two
 * machines can speak of a fix in either order, and a late "not merged" says
 * nothing against a merge that GitHub made.
 */
export function weight(outcome: MergeOutcome | null | undefined): 0 | 1 | 2 | 3 {
  if (!outcome) return 0;
  if (outcome.merged) return 3;
  return outcome.why === "rights" ? 1 : 2;
}

/**
 * Whether it ends the fix. `rights` is a word about one machine alone: the
 * fix stays listed, for the owner's others and for that one once it can.
 */
export function settles(outcome: MergeOutcome): boolean {
  return weight(outcome) > 1;
}

/** Whether two are the same, as when Wake says one again after an answer that got lost. */
export function sameOutcome(a: MergeOutcome, b: MergeOutcome): boolean {
  if (a.merged) return b.merged && a.commit === b.commit;
  return !b.merged && a.why === b.why;
}

/** Whether `outcome` may be kept of a fix that has `before`: it counts for more, or is the same again. */
export function takes(before: MergeOutcome | null | undefined, outcome: MergeOutcome): boolean {
  return weight(outcome) > weight(before) || (!!before && sameOutcome(before, outcome));
}

/** Whose place the key is: its agent and that agent's owner. A key that opens nothing is UNPAIRED. */
export const holder = query({
  args: { key: v.string() },
  returns: v.object({ agent: v.string(), owner: v.string(), scope: v.optional(v.string()) }),
  handler: async (ctx, args) => {
    const { agent, owner, scope } = await placeOf(ctx, args.key);
    return { agent, owner, ...(scope === undefined ? {} : { scope }) };
  },
});
