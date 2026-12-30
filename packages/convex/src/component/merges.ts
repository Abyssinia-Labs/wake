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
};

const WHYS = ["head", "conflict", "checks", "closed", "rights", "branch"] as const;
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
export function readOutcome(sent: unknown): MergeOutcome | null {
  if (typeof sent !== "object" || sent === null || Array.isArray(sent)) return null;
  const { merged, commit, why, ...rest } = sent as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return null;
  if (merged === true && why === undefined && typeof commit === "string" && COMMIT.test(commit)) {
    return { merged, commit };
  }
  const known = WHYS.find((one) => one === why);
  return merged === false && commit === undefined && known ? { merged, why: known } : null;
}

/**
 * Whether it ends the fix. `rights` is a word about one machine alone: the
 * fix stays listed for the owner's others, and any other outcome replaces it.
 */
export function settles(outcome: MergeOutcome): boolean {
  return outcome.merged || outcome.why !== "rights";
}

/** Whether two are the same, as when Wake sends one again after an answer that got lost. */
export function sameOutcome(a: MergeOutcome, b: MergeOutcome): boolean {
  if (a.merged) return b.merged && a.commit === b.commit;
  return !b.merged && a.why === b.why;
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
