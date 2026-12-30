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
};

const WHYS = ["head", "conflict", "checks", "closed", "rights", "branch"] as const;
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
   */
  list: (who: MergeHolder) => LiveFix[] | Promise<LiveFix[]>;
  /**
   * What became of one. True once it is kept or when the same one already
   * is (`sameOutcome`); false when there is no such fix of `who.owner`'s, or
   * another outcome has settled it. Keep it in one statement that asks for
   * all of that, since two machines can call at once. Once one `settles` it,
   * list it no more. `rights` doesn't: show it to the owner, go on listing
   * the fix, and let any other outcome take its place.
   */
  merged: (
    who: MergeHolder,
    one: { id: string; outcome: MergeOutcome },
  ) => boolean | Promise<boolean>;
};

/** Wake reads this many of a list. */
const MOST = 20;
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
  sent: unknown,
): Promise<{ taken: boolean } | null> {
  if (!host) return null;
  const who = await holderOf(c, key);
  const outcome = readOutcome(sent);
  return { taken: outcome !== null && (await host.merged(who, { id, outcome })) };
}
