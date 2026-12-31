// Whether a dependency update may be merged with nobody looking (the spec's
// "What Wake merges", updates). On top of all that holds for a live fix
// (judge.ts): the checks this machine's owner named passed, the change is
// versions alone (update-diff.ts), and all of it on top of the default branch
// as it is now, since two updates that pass apart can break each other.
import type { LiveFix } from "../contract-merge";
import type { Asked } from "./asked";
import { type Check, type GitHubUpdates, TooMany } from "./github-update";
import { type Judged, judge, type Pull } from "./judge";
import { isUpdateFile, judgeDiff } from "./update-diff";

/**
 * How often one pull request is brought up to date before it is a person's.
 * What GitHub has done of it is counted there and what it was asked for here,
 * so a lost answer or a restart forgets none.
 */
export const MOST_REFRESHED = 5;
/** How long GitHub has for it before it is asked again. It takes seconds, when it does it. */
export const REFRESH_MS = 10 * 60_000;

/**
 * How the checks stand, as GitHub's own words for all of them together.
 * GitHub's word itself won't do: one run that was stopped for a newer one
 * makes it a failure for good, and no check at all makes it nothing.
 */
export function standingOf(checks: readonly Check[], named: readonly string[]): string {
  const of = (name: string) => checks.filter((one) => one.name === name).map((one) => one.state);
  if (checks.some((one) => one.state === "runs")) return "PENDING";
  const failed = checks.filter((one) => one.state === "failed").map((one) => one.name);
  // One the owner named never fails and passes. Any other may have been run again since.
  if (failed.some((name) => named.includes(name) || !of(name).includes("passed"))) return "FAILURE";
  // One that isn't there yet may still come.
  if (named.length === 0 || named.some((name) => !of(name).includes("passed"))) return "PENDING";
  return "SUCCESS";
}

const no = (why: "diff" | "major" | "behind"): Judged => ({ outcome: { merged: false, why } });

export class Updates {
  /** What was found of a change between two commits, which is that for good. */
  private readonly judged = new Map<string, "diff" | "major" | null>();

  constructor(
    private readonly hub: GitHubUpdates,
    private readonly asked: Asked,
    private readonly now: () => number,
  ) {}

  /** `named`: the checks that have to pass, from this machine's owner. */
  async judge(
    fix: LiveFix,
    seen: Pull | null,
    named: readonly string[],
  ): Promise<Judged | { later: string }> {
    if (seen?.state !== "OPEN") return judge(fix, seen);
    if (seen.head !== fix.head) {
      const judged = judge(fix, seen);
      const isMoved =
        "outcome" in judged && !judged.outcome.merged && judged.outcome.why === "head";
      if (!isMoved || !(await this.hub.isRefreshed(fix, seen.head))) return judged;
      return { later: "brought up to date, and waits for the app to list its new commit" };
    }
    const checks = standingOf(await this.hub.checks(fix), named);
    // Not GitHub's own two for checks that don't count here, and for a branch that is behind.
    const passed = checks === "SUCCESS" && ["UNSTABLE", "BEHIND"].includes(seen.status);
    const judged = judge(fix, { ...seen, checks, ...(passed ? { status: "CLEAN" } : {}) });
    const goesOn = "merge" in judged || ("wait" in judged && judged.wait === "checks");
    // While the checks run, the rest is found out already: nobody waits two hours to hear "major".
    return goesOn ? await this.change(fix, judged) : judged;
  }

  private async change(fix: LiveFix, judged: Judged): Promise<Judged | { later: string }> {
    let behind: number;
    let refreshed: number;
    try {
      const change = await this.hub.change(fix);
      ({ behind, refreshed } = change);
      const key = `${fix.repo} ${change.from} ${fix.head}`;
      let found = this.judged.get(key);
      if (found === undefined) {
        const its = change.files.every(
          (one) => one.status === "modified" && isUpdateFile(one.path),
        );
        // Read only when all of them may change at all.
        found = its ? judgeDiff(await this.files(fix, change)) : "diff";
        this.judged.set(key, found);
      }
      if (found) return no(found);
    } catch (error) {
      if (error instanceof TooMany) return no("diff");
      throw error;
    }
    if (behind === 0) return judged;
    const about = `${fix.repo}#${fix.pull} ${fix.head}`;
    const times = await this.asked.times(about);
    if (this.now() - (times.at(-1) ?? Number.NEGATIVE_INFINITY) < REFRESH_MS) {
      return {
        later: "not merged yet, because GitHub still has to bring it up to date as Wake asked",
      };
    }
    if (refreshed + times.length >= MOST_REFRESHED) return no("behind");
    await this.asked.add(about, this.now());
    await this.hub.refresh(fix);
    return {
      later: "not merged yet, because Wake brings it up to date with the default branch first",
    };
  }

  private async files(fix: LiveFix, change: { from: string; files: { path: string }[] }) {
    return await Promise.all(change.files.map(({ path }) => this.hub.file(fix, change.from, path)));
  }
}
