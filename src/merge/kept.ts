// What became of the live fixes this machine was asked to merge, for
// `wakectl merges`, and so that each is said once: `merges.json` in Wake's
// folder. The last 50 are kept.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Paths, writeJson } from "../config";
import { isCommit, isId, isRecord, isRepo } from "../contract";
import { type MergeOutcome, NOT_MERGED, type NotMerged } from "../contract-merge";
import { oneAtATime } from "../turns";

export type KeptMerge = {
  domain: string;
  id: string;
  repo: string;
  pull: number;
  head: string;
  at: number;
  outcome: MergeOutcome;
  /** Whether the app has answered it. */
  told: boolean;
};

const KEEP = 50;

export const mergesFile = (p: Pick<Paths, "home">): string => join(p.home, "merges.json");

function outcomeOf(v: unknown): MergeOutcome | null {
  if (!isRecord(v)) return null;
  if (v.merged === true) return isCommit(v.commit) ? { merged: true, commit: v.commit } : null;
  const why = NOT_MERGED.find((one) => one === v.why);
  return v.merged === false && why ? { merged: false, why } : null;
}

function keptOf(v: unknown): KeptMerge | null {
  if (!isRecord(v) || typeof v.domain !== "string" || !isId(v.id) || !isRepo(v.repo)) return null;
  const { domain, id, repo, pull, head, at } = v;
  const outcome = outcomeOf(v.outcome);
  if (!outcome || typeof pull !== "number" || typeof at !== "number" || !isCommit(head)) {
    return null;
  }
  return { domain, id, repo, pull, head, at, outcome, told: v.told === true };
}

/** Oldest first; an entry that can't be read is left out. */
export async function readKept(file: string): Promise<KeptMerge[]> {
  try {
    const raw: unknown = JSON.parse(await readFile(file, "utf8"));
    return (Array.isArray(raw) ? raw : []).flatMap((one) => keptOf(one) ?? []);
  } catch {
    return [];
  }
}

type Named = Pick<KeptMerge, "domain" | "id" | "head">;
export const sameFix = (a: Named, b: Named): boolean =>
  a.domain === b.domain && a.id === b.id && a.head === b.head;

/** Adds it, in place of what was known of the same fix. */
export async function keepMerge(file: string, one: KeptMerge): Promise<void> {
  await oneAtATime(file, async () => {
    const others = (await readKept(file)).filter((other) => !sameFix(other, one));
    await writeJson(file, [...others, one].slice(-KEEP));
  });
}

const WORDS: Record<NotMerged, string> = {
  head: "it isn't at the commit that went live any more",
  conflict: "it no longer applies to the default branch without a conflict",
  checks: "GitHub's checks, reviews or rules hold it",
  closed: "it was closed without being merged",
  rights: "your GitHub sign-in on this machine can't merge it (gh auth status)",
  branch: "it isn't from an incident's fix branch of that repository into its default branch",
};

/** Why it wasn't merged, in words for the log and for `wakectl merges`. */
export const says = (why: NotMerged): string => WORDS[why];
