// Whether a dependency update may be merged with nobody looking (the spec's
// "What Wake merges", updates). On top of all that holds for a live fix
// (judge.ts): the checks this machine's owner named passed, the change is
// versions alone (files/judge-files.ts), and all of it on top of the default
// branch as it is now, since two updates that pass apart can break each other.
import type { NamedCheck } from "../consent";
import type { LiveFix } from "../contract-merge";
import { type Ask, type Asked, HistoryUnread } from "./asked";
import { standingOf } from "./checks";
import { besideOf, type Files, isUpdateFile, judgeFiles } from "./files/judge-files";
import { type Change, type GitHubUpdates, TooMany } from "./github-update";
import { type Judged, judge, type Pull } from "./judge";
import { nameOf } from "./named";
import { Published, type Registry } from "./registry";

/** How often one pull request is brought up to date, at any of its commits, before it is a person's. */
export const MOST_REFRESHED = 5;
/** How long GitHub has for it before it is asked again. It takes seconds, when it does it. */
export const REFRESH_MS = 10 * 60_000;

const no = (why: "diff" | "major" | "behind"): Judged => ({ outcome: { merged: false, why } });

/** `T` is why Wake may do nothing on GitHub just now, as merges.ts says it. */
export type Leave<T> = {
  /** Asked right before anything changes on GitHub; null when it may. */
  held: () => Promise<T | null>;
  /** Whether an app may still list a pull request. */
  mayList: (pull: string) => boolean;
};
type Found<T> = Judged | { later: string } | { held: T };

export class Updates {
  /** What was found of a change between two commits, which is that for good. */
  private readonly judged = new Map<string, "diff" | "major" | null>();

  private readonly published: Published;
  /** Pull requests that wait for `refreshes.json` to be readable again. */
  private readonly stuck = new Set<string>();

  constructor(
    private readonly hub: GitHubUpdates,
    private readonly asked: Asked,
    registry: Registry,
    private readonly now: () => number,
  ) {
    this.published = new Published(registry);
  }

  /** Why GitHub doesn't have to be asked at all about this one now; null when it does. */
  async stops(fix: LiveFix): Promise<{ later: string } | null> {
    if (!this.stuck.has(nameOf(fix))) return null;
    return await this.withHistory(fix, async () => null);
  }

  /** Runs `then`, or says what has to be done first when what was asked before can't be read. */
  private async withHistory<T>(
    fix: LiveFix,
    then: (asks: Ask[]) => Promise<T>,
  ): Promise<T | { later: string }> {
    const pull = nameOf(fix);
    try {
      const its = await then(await this.asked.of(pull));
      this.stuck.delete(pull);
      return its;
    } catch (error) {
      if (!(error instanceof HistoryUnread)) throw error;
      this.stuck.add(pull);
      return {
        later: `not merged yet: it lacks commits of the default branch, and ${error.message}`,
      };
    }
  }

  /** `named`: the checks that have to pass, from this machine's owner. */
  async judge<T>(
    fix: LiveFix,
    seen: Pull | null,
    named: readonly NamedCheck[],
    leave: Leave<T>,
  ): Promise<Found<T>> {
    if (seen?.state !== "OPEN") return judge(fix, seen);
    if (seen.head !== fix.head) {
      const judged = judge(fix, seen);
      const isMoved =
        "outcome" in judged && !judged.outcome.merged && judged.outcome.why === "head";
      if (!isMoved || !(await this.hub.isRefreshed(fix, seen.head, seen.defaultHead)))
        return judged;
      return { later: "brought up to date, and waits for the app to list its new commit" };
    }
    const checks = standingOf(await this.hub.checks(fix), named);
    // Not GitHub's own two for checks that don't count here, and for a branch that is behind.
    const passed = checks === "SUCCESS" && ["UNSTABLE", "BEHIND"].includes(seen.status);
    const judged = judge(fix, { ...seen, checks, ...(passed ? { status: "CLEAN" } : {}) });
    const goesOn = "merge" in judged || ("wait" in judged && judged.wait === "checks");
    // While the checks run, the rest is found out already: nobody waits two hours to hear "major".
    return goesOn ? await this.change(fix, seen.defaultHead, judged, leave) : judged;
  }

  private async change<T>(
    fix: LiveFix,
    base: string,
    judged: Judged,
    leave: Leave<T>,
  ): Promise<Found<T>> {
    let behind: number;
    let refreshed: number;
    try {
      const change = await this.hub.change(fix, base);
      ({ behind, refreshed } = change);
      const key = `${fix.repo} ${change.from} ${fix.head}`;
      let found = this.judged.get(key);
      if (found === undefined) {
        const its = change.files.every(
          (one) => one.status === "modified" && isUpdateFile(one.path),
        );
        // Read only when all of them may change at all.
        const files: Files = its ? await this.read(fix, change) : { why: "diff" };
        if ("why" in files) found = files.why;
        else found = (await this.published.areTrue(files.claims)) ? null : "diff";
        this.judged.set(key, found);
      }
      if (found) return no(found);
    } catch (error) {
      if (error instanceof TooMany) return no("diff");
      throw error;
    }
    if (behind === 0) return judged;
    return await this.withHistory(fix, (asks) => this.refresh(fix, refreshed, asks, leave));
  }

  /** Has GitHub bring it up to date, unless it still has to or has done so often enough. */
  private async refresh<T>(
    fix: LiveFix,
    refreshed: number,
    asks: readonly Ask[],
    leave: Leave<T>,
  ): Promise<Found<T>> {
    const ofThis = asks.filter((one) => one.head === fix.head);
    if (this.now() - (ofThis.at(-1)?.at ?? Number.NEGATIVE_INFINITY) < REFRESH_MS) {
      return {
        later: "not merged yet, because GitHub still has to bring it up to date as Wake asked",
      };
    }
    // What GitHub did of it is in the branch, unless somebody rewrote that; what it was asked is kept here.
    const times = Math.max(asks.length, refreshed + ofThis.length);
    if (times >= MOST_REFRESHED) return no("behind");
    // Held already, it isn't counted.
    const held = await leave.held();
    if (held !== null) return { held };
    await this.asked.add(nameOf(fix), { head: fix.head, at: this.now() }, leave.mayList);
    // And again: writing that down took its time, and this is what counts.
    const heldSince = await leave.held();
    if (heldSince !== null) return { held: heldSince };
    await this.hub.refresh(fix);
    return {
      later: "not merged yet, because Wake brings it up to date with the default branch first",
    };
  }

  private async read(fix: LiveFix, { from, files }: Change): Promise<Files> {
    const paths = files.map((one) => one.path);
    const { manifests, lockfiles } = besideOf(paths);
    const whole = (all: string[]) => Promise.all(all.map((path) => this.hub.file(fix, from, path)));
    const there = async (all: string[]) => {
      const has = await Promise.all(all.map((path) => this.hub.has(fix, path)));
      return all.filter((_, i) => has[i]);
    };
    const [changed, unchanged, left] = await Promise.all([
      whole(paths),
      there(manifests).then(whole),
      there(lockfiles),
    ]);
    return judgeFiles(changed, { manifests: unchanged, lockfiles: left });
  }
}
