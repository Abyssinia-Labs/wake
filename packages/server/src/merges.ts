// The live fixes a machine may merge (the spec's "What Wake merges"):
// `GET merges` lists them and `POST merged` says what became of one. The app
// lists its own fixes and keeps the outcomes; this checks the place key and
// the outcome's shape. The same rules as `@abyssinia-labs/wake-convex`'s.
import { placeOf, type WakeContext } from "./wire";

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

/** Whose machine asks: the agent it is paired with and that agent's owner, as you gave them. */
export type MergeHolder = { agent: string; owner: string; scope?: string };

export type MergeHooks = {
  /**
   * The fixes of `who.owner` alone that are live and that nothing has
   * settled yet (`settles`), oldest first. List one only once the owner
   * approved exactly `head` and it is live and well: Wake merges what is here.
   * A dependency update (`rule: "update"`) needs neither: list it once its
   * pull request is open, where your owner switched that on.
   * It looks again for as long as you list one, so end that some day. When
   * anything in an entry changes, give it a new `id`.
   */
  list: (who: MergeHolder) => LiveFix[] | Promise<LiveFix[]>;
  /**
   * What became of one. False unless there is such a fix of `who.owner`'s
   * with that very `pull` and `head`, and unless its outcome `takes` this
   * one: `merged` replaces any other, however late it comes, and nothing
   * replaces it. True once it is kept. Keep it in one statement that asks
   * for all of that (`weight`), since two machines can call at once. Once one
   * `settles` the fix, list it no more. `rights` doesn't: show it to the
   * owner and go on listing.
   */
  merged: (who: MergeHolder, one: MergeReport) => boolean | Promise<boolean>;
};

/** Wake reads this many of a list. */
const MOST = 20;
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

async function holderOf(c: WakeContext, key: string): Promise<MergeHolder> {
  const { agent, owner, scope } = await placeOf(c, key);
  return { agent, owner, ...(scope === undefined ? {} : { scope }) };
}

/** The live fixes of this place's owner; null where the host lists none. */
export async function toMerge(
  c: WakeContext,
  host: MergeHooks | undefined,
  key: string,
): Promise<LiveFix[] | null> {
  if (!host) return null;
  return (await host.list(await holderOf(c, key))).slice(0, MOST);
}

/** What became of one; null where the host lists none. */
export async function merged(
  c: WakeContext,
  host: MergeHooks | undefined,
  key: string,
  id: string,
  sent: Record<string, unknown>,
): Promise<{ taken: boolean } | null> {
  if (!host) return null;
  const who = await holderOf(c, key);
  const report = readReport(id, sent);
  return { taken: report !== null && (await host.merged(who, report)) };
}
