// What `wakectl merges` shows of the live fixes this machine looked at:
// `merges.json` in Wake's folder, the last 50. It is only for a person to
// read. Whether a fix is merged never rests on it: the app says what to do,
// and GitHub how the pull request stands (merges.ts).
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Paths, writeJson } from "../config";
import { isCommit, isRecord, isRepo } from "../contract";
import { type MergeOutcome, NOT_MERGED, type NotMerged } from "../contract-merge";
import { oneAtATime } from "../turns";

/** What one look found: what became of the fix, or in words why that isn't known yet. */
export type Found = { outcome: MergeOutcome } | { later: string };
/** `at` is when it was first found so. */
export type Shown = { domain: string; repo: string; pull: number; at: number } & Found;

const KEEP = 50;

export const mergesFile = (p: Pick<Paths, "home">): string => join(p.home, "merges.json");

function foundOf(v: Record<string, unknown>): Found | null {
  if (typeof v.later === "string") return { later: v.later };
  const { outcome } = v;
  if (!isRecord(outcome)) return null;
  const { merged, commit, why } = outcome;
  if (merged === true) return isCommit(commit) ? { outcome: { merged, commit } } : null;
  const known = NOT_MERGED.find((one) => one === why);
  return merged === false && known ? { outcome: { merged, why: known } } : null;
}

function shownOf(v: unknown): Shown | null {
  if (!isRecord(v) || typeof v.domain !== "string" || !isRepo(v.repo)) return null;
  const { domain, repo, pull, at } = v;
  const found = foundOf(v);
  if (!found || typeof pull !== "number" || typeof at !== "number") return null;
  return { domain, repo, pull, at, ...found };
}

/** Oldest first; a line that can't be read is left out. */
export async function readShown(file: string): Promise<Shown[]> {
  try {
    const raw: unknown = JSON.parse(await readFile(file, "utf8"));
    return (Array.isArray(raw) ? raw : []).flatMap((one) => shownOf(one) ?? []);
  } catch {
    return [];
  }
}

/**
 * Puts it in place of what was shown of that pull request. The same again
 * changes nothing, and neither does anything after "merged": that stays true,
 * also when this machine can't see the pull request any more.
 */
export async function show(file: string, one: Shown): Promise<void> {
  await oneAtATime(file, async () => {
    const all = await readShown(file);
    const its = (other: Shown): boolean =>
      other.domain === one.domain && other.repo === one.repo && other.pull === one.pull;
    const before = all.find(its);
    if (before && (isMerged(before) || wordsOf(before) === wordsOf(one))) return;
    await writeJson(file, [...all.filter((other) => !its(other)), one].slice(-KEEP));
  });
}

const isMerged = (found: Found): boolean => "outcome" in found && found.outcome.merged;

const WHY: Record<Exclude<NotMerged, "rights">, string> = {
  head: "it isn't at the commit the app named any more",
  conflict: "it no longer applies to the default branch without a conflict",
  checks: "GitHub's checks, reviews or rules hold it",
  closed: "it was closed without being merged",
  branch: "it isn't from a branch of that repository that Wake may merge into its default branch",
  diff: "it changes more than the versions of dependencies",
  major: "it brings a new major version, which may break something",
  behind: "it still isn't up to date with the default branch after Wake asked GitHub five times",
};

/** What was found, in words for the log and for `wakectl merges`, to be read after the pull request's name. */
export function wordsOf(found: Found): string {
  if ("later" in found) return found.later;
  const { outcome } = found;
  if (outcome.merged) return `merged as ${outcome.commit.slice(0, 7)}`;
  // Not "not merged": who can't see it can't tell.
  if (outcome.why === "rights") {
    return "can't be seen or can't be merged with your GitHub sign-in on this machine (gh auth status)";
  }
  return `not merged: ${WHY[outcome.why]}`;
}
