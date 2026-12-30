// Merging a fix once the version its owner approved is live (WAK-34; the
// spec's "What Wake merges"). It is the listener's own work, never a run's:
// an agent has no way here. The app says which fix is live; this machine's
// owner says where Wake may merge, and GitHub says whether it still can.
//
// Every try begins by looking at GitHub, so a lost answer, a restart or
// another machine of the same owner never leads to a second merge or to a
// wrong word about the first.
import { mergesLine } from "../commands/repos";
import { type Config, mergesAllowed } from "../config";
import { asLiveFixes, type LiveFix, type MergeOutcome } from "../contract-merge";
import { messageOf } from "../log";
import { oneAtATime } from "../turns";
import type { MergeCalls } from "./calls";
import { type GitHub, NoAnswer } from "./github";
import { type Judged, judge } from "./judge";
import { type KeptMerge, sameFix, says } from "./kept";

export type MergesDeps = {
  github: GitHub;
  /** Read again before each merge, so taking the consent back holds at once. */
  readConfig: () => Promise<Config>;
  isPaused: () => boolean;
  kept: () => Promise<KeptMerge[]>;
  keep: (one: KeptMerge) => Promise<void>;
  note: (line: string) => void;
  now?: () => number;
};

/** What a place gives it: its calls, as long as it is connected. */
export type MergePlace = { merges: MergeCalls };

const AGAIN_MS = 60_000;
const MOST_AGAIN_MS = 60 * 60_000;
/** How long checks may still run, and GitHub may make up its mind, before the owner hears of it. */
export const WAIT_MS = 2 * 60 * 60_000;
/** And how long a sign-in that can't merge waits, so that another machine's that can goes first. */
export const RIGHTS_MS = 90_000;
/** Merge calls GitHub refuses by its rules before that is the answer: a base that just moved passes. */
export const MOST_REFUSED = 5;

type Watched = {
  domain: string;
  place: MergePlace;
  stop: () => void;
  fixes: LiveFix[];
};
/** What is known of a fix between two tries. */
type Tried = {
  after: number;
  tries: number;
  refused: number;
  since: Partial<Record<Held, number>>;
};
/** What can keep a try from its answer for a while: GitHub or its checks, or the sign-in here. */
type Held = "undecided" | "rights";
/** `later` is why, as a line for the log. */
type Step = { outcome: MergeOutcome } | { later: string } | null;

export class Merges {
  private readonly watched = new Map<string, Watched>();
  private readonly tried = new Map<string, Tried>();
  private readonly busy = new Set<string>();
  /** Said to the app and answered: never again while it is listed. */
  private readonly done = new Set<string>();
  /** Lines said once, by the fix or the app they are about. */
  private readonly noted = new Set<string>();

  constructor(private readonly o: MergesDeps) {}

  private now(): number {
    return this.o.now?.() ?? Date.now();
  }

  /** On the listener's tick: asks the places whose owner allows a merge, and no others. */
  look(config: Config, live: ReadonlyMap<string, MergePlace>): void {
    for (const [key, one] of this.watched) {
      const allowed = (config.merges[one.domain]?.length ?? 0) > 0;
      if (allowed && live.get(key) === one.place && config.apps[key]) continue;
      one.stop();
      this.watched.delete(key);
    }
    for (const [key, place] of live) {
      const domain = config.apps[key]?.domain;
      if (!domain || this.watched.has(key) || !config.merges[domain]?.length) continue;
      const one: Watched = { domain, place, stop: () => undefined, fixes: [] };
      this.watched.set(key, one);
      one.stop = place.merges.watch(
        (value) => this.heard(one, value),
        () => this.once(domain, `${domain} doesn't say which fixes are live, so Wake merges none.`),
      );
    }
    this.pump();
  }

  private heard(one: Watched, value: unknown): void {
    try {
      const { fixes, rejected } = asLiveFixes(value);
      if (rejected > 0) {
        this.once(
          `${one.domain} rejected`,
          `${one.domain} listed ${rejected} fix${rejected === 1 ? "" : "es"} to merge that Wake cannot read; update Wake?`,
        );
      }
      one.fixes = fixes;
      this.pump();
    } catch (error) {
      this.once(`${one.domain} list`, messageOf(error));
    }
  }

  private once(about: string, line: string): void {
    if (this.noted.has(`${about}\n${line}`)) return;
    this.noted.add(`${about}\n${line}`);
    this.o.note(line);
  }

  private pump(): void {
    if (this.o.isPaused()) return;
    for (const one of this.watched.values()) {
      for (const fix of one.fixes) {
        const key = `${one.domain} ${fix.id} ${fix.head}`;
        if (this.done.has(key) || this.busy.has(key)) continue;
        if ((this.tried.get(key)?.after ?? 0) > this.now()) continue;
        this.busy.add(key);
        // One at a time in a repository: a merge moves the base under the next one.
        void oneAtATime(`merge ${fix.repo}`, () => this.take(one, fix, key))
          .catch((error) => {
            this.later(key);
            this.once(key, `Could not merge ${nameOf(fix)}: ${messageOf(error)}`);
          })
          .finally(() => this.busy.delete(key));
      }
    }
  }

  /** The next try, later each time. */
  private later(key: string): Tried {
    const before = this.tried.get(key) ?? { after: 0, tries: 0, refused: 0, since: {} };
    const wait = Math.min(AGAIN_MS * 2 ** Math.min(before.tries, 10), MOST_AGAIN_MS);
    const next = { ...before, tries: before.tries + 1, after: this.now() + wait };
    this.tried.set(key, next);
    return next;
  }

  /** Looks again in a minute, however often it has: nothing went wrong. */
  private soon(key: string): Tried {
    const next = { ...this.later(key), tries: 0, after: this.now() + AGAIN_MS };
    this.tried.set(key, next);
    return next;
  }

  /** Whether `why` has held it for `most` by now, counted from the first time it did. */
  private held(key: string, why: Held, most: number): boolean {
    const next = this.soon(key);
    const since = next.since[why] ?? this.now();
    this.tried.set(key, { ...next, since: { [why]: since } });
    return this.now() - since >= most;
  }

  private async take(one: Watched, fix: LiveFix, key: string): Promise<void> {
    if (!this.wanted(one, fix)) return;
    const mine = { domain: one.domain, id: fix.id, head: fix.head };
    const before = (await this.o.kept()).find((other) => sameFix(other, mine));
    if (before?.told) {
      this.done.add(key);
      return;
    }
    const step = await this.settle(one, fix, key);
    if (!step) return;
    if ("later" in step) {
      this.once(key, step.later);
      return;
    }
    const { outcome } = step;
    this.once(
      key,
      outcome.merged
        ? `${nameOf(fix)} is merged, as ${outcome.commit.slice(0, 7)}: the version that went live on ${one.domain}.`
        : `Not merged: ${nameOf(fix)}. Live on ${one.domain}, but ${says(outcome.why)}.`,
    );
    const { repo, pull } = fix;
    const record = { ...mine, repo, pull, at: before?.at ?? this.now(), outcome };
    await this.o.keep({ ...record, told: false });
    const taken = await one.place.merges.tell(fix.id, outcome);
    if (taken === null) {
      this.later(key);
      this.once(
        `${key} told`,
        `${one.domain} hasn't heard about ${nameOf(fix)} yet; Wake tries again.`,
      );
      return;
    }
    if (!taken) this.o.note(`${one.domain} had an answer for ${nameOf(fix)} already.`);
    this.done.add(key);
    await this.o.keep({ ...record, told: true });
  }

  /** Whether the app still lists it as live, and nothing here holds Wake back: asked again as a try goes on. */
  private wanted(one: Watched, fix: LiveFix): boolean {
    const listed = one.fixes.some((other) => other.id === fix.id && other.head === fix.head);
    return listed && [...this.watched.values()].includes(one) && !this.o.isPaused();
  }

  private async allowed(domain: string, fix: LiveFix): Promise<boolean> {
    return mergesAllowed(await this.o.readConfig(), domain, fix.repo);
  }

  /** One try: what became of the fix, or why that isn't known yet; null when it isn't this machine's to merge. */
  private async settle(one: Watched, fix: LiveFix, key: string): Promise<Step> {
    const { domain } = one;
    if (!(await this.allowed(domain, fix))) {
      this.soon(key);
      this.once(
        key,
        `${nameOf(fix)} is live on ${domain}, and Wake may not merge there: ${mergesLine(domain, fix.repo)}`,
      );
      return null;
    }
    try {
      const judged = judge(fix, await this.o.github.look(fix));
      if (!("merge" in judged)) return this.decided(judged, fix, key);
      if (!(await this.allowed(domain, fix)) || !this.wanted(one, fix)) {
        this.soon(key);
        return null;
      }
      const made = await this.o.github.merge(fix, judged.merge);
      if ("commit" in made) return { outcome: { merged: true, commit: made.commit } };
      // Refused, or the answer got lost: only what GitHub has now says which.
      const now = judge(fix, await this.o.github.look(fix));
      if (!("merge" in now)) return this.decided(now, fix, key);
      if (made.refused === "rights") return this.decided(NO_RIGHTS, fix, key);
      const refused = (this.tried.get(key)?.refused ?? 0) + (made.refused === "rules" ? 1 : 0);
      if (refused >= MOST_REFUSED) return { outcome: { merged: false, why: "checks" } };
      this.tried.set(key, { ...this.later(key), refused });
      return { later: `GitHub refused to merge ${nameOf(fix)}, and Wake asks again: ${made.says}` };
    } catch (error) {
      if (!(error instanceof NoAnswer)) throw error;
      this.later(key);
      return {
        later: `Wake can't tell yet how ${nameOf(fix)} stands on GitHub: ${messageOf(error)}`,
      };
    }
  }

  /** A verdict that may still change waits; any other is the answer. */
  private decided(judged: Exclude<Judged, { merge: unknown }>, fix: LiveFix, key: string): Step {
    if ("wait" in judged) {
      if (this.held(key, "undecided", WAIT_MS))
        return { outcome: { merged: false, why: "checks" } };
      const why =
        judged.wait === "checks" ? "its checks still run" : "GitHub is still looking at it";
      return { later: `${nameOf(fix)} waits to be merged: ${why}` };
    }
    const { outcome } = judged;
    if (outcome.merged || outcome.why !== "rights" || this.held(key, "rights", RIGHTS_MS)) {
      return { outcome };
    }
    return { later: `${nameOf(fix)} waits to be merged: ${says("rights")}` };
  }
}

const NO_RIGHTS = { outcome: { merged: false, why: "rights" } } as const;

const nameOf = (fix: Pick<LiveFix, "repo" | "pull">): string => `${fix.repo}#${fix.pull}`;
