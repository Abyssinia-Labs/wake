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
import { ownTurns } from "../turns";
import type { MergeCalls } from "./calls";
import { type GitHub, NoAnswer } from "./github";
import { type Judged, judge } from "./judge";
import { fixKey, givenUp, type KeptMerge, says } from "./kept";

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
export type MergePlace = { merges: MergeCalls; connected(): boolean };

const AGAIN_MS = 60_000;
const MOST_AGAIN_MS = 60 * 60_000;
/** How long checks may still run, and GitHub may make up its mind, before the owner hears of it. */
export const WAIT_MS = 2 * 60 * 60_000;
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
  /** Since when GitHub or its checks have kept it undecided. */
  since: number | null;
};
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
  private readonly inTurn = ownTurns();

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
        (missing) => {
          one.fixes = [];
          if (!missing) return;
          this.once(domain, `${domain} doesn't say which fixes are live, so Wake merges none.`);
        },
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
      one.fixes = [];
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
        const key = fixKey(one.domain, fix);
        if (this.done.has(key) || this.busy.has(key)) continue;
        if ((this.tried.get(key)?.after ?? 0) > this.now()) continue;
        this.busy.add(key);
        // One at a time in a repository: a merge moves the base under the next one.
        void this.inTurn(fix.repo, () => this.take(one, fix, key))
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
    const before = this.tried.get(key) ?? { after: 0, tries: 0, refused: 0, since: null };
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

  private async take(one: Watched, fix: LiveFix, key: string): Promise<void> {
    if (!this.wanted(one, fix)) return;
    const kept = (await this.o.kept()).find((other) => fixKey(other.domain, other) === key);
    const decided = kept ?? (await this.decide(one, fix, key));
    if (decided) await this.tell(one, decided, key);
  }

  /** What became of the fix, kept before a word of it is said: from then on it is never decided again. */
  private async decide(one: Watched, fix: LiveFix, key: string): Promise<KeptMerge | null> {
    const step = await this.settle(one, fix, key);
    if (!step) return null;
    if ("later" in step) {
      this.once(key, step.later);
      return null;
    }
    const { outcome } = step;
    this.once(
      key,
      outcome.merged
        ? `${nameOf(fix)} is merged, as ${outcome.commit.slice(0, 7)}: the version that went live on ${one.domain}.`
        : `Not merged: ${nameOf(fix)}. Live on ${one.domain}, but ${says(outcome.why)}.`,
    );
    const decided = { ...fix, domain: one.domain, at: this.now(), outcome, told: false };
    await this.o.keep(decided);
    return decided;
  }

  /** Tells the app what was decided, again and again for a day when no answer comes. */
  private async tell(one: Watched, decided: KeptMerge, key: string): Promise<void> {
    const about = `what became of ${nameOf(decided)}`;
    if (decided.told || givenUp(decided, this.now())) {
      this.done.add(key);
      if (!decided.told) this.once(`${key} told`, `${one.domain} never confirmed ${about}.`);
      return;
    }
    const taken = await one.place.merges.tell(decided.id, decided.outcome);
    if (taken === null) {
      this.later(key);
      this.once(
        `${key} told`,
        `${one.domain} hasn't confirmed ${about}; Wake tells it again, for a day at most.`,
      );
      return;
    }
    if (!taken) this.o.note(`${one.domain} didn't take ${about}: it has another answer already.`);
    this.done.add(key);
    await this.o.keep({ ...decided, told: true });
  }

  /** Whether the app still lists this very fix as live, and nothing here holds Wake back: asked again as a try goes on. */
  private wanted(one: Watched, fix: LiveFix): boolean {
    const key = fixKey(one.domain, fix);
    const listed = one.fixes.some((other) => fixKey(one.domain, other) === key);
    // A list from before the connection went can have been withdrawn since.
    const watched = one.place.connected() && [...this.watched.values()].includes(one);
    return listed && watched && !this.o.isPaused();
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
      if (made.refused === "rights") return { outcome: { merged: false, why: "rights" } };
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

  /** A verdict that may still change waits for a while; any other is the answer. */
  private decided(judged: Exclude<Judged, { merge: unknown }>, fix: LiveFix, key: string): Step {
    if (!("wait" in judged)) return judged;
    const next = this.soon(key);
    const since = next.since ?? this.now();
    this.tried.set(key, { ...next, since });
    if (this.now() - since >= WAIT_MS) return { outcome: { merged: false, why: "checks" } };
    const why = judged.wait === "checks" ? "its checks still run" : "GitHub is still looking at it";
    return { later: `${nameOf(fix)} waits to be merged: ${why}` };
  }
}

const nameOf = (fix: Pick<LiveFix, "repo" | "pull">): string => `${fix.repo}#${fix.pull}`;
