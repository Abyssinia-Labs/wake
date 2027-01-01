// Merging a fix once the version its owner approved is live (WAK-34; the
// spec's "What Wake merges"). It is the listener's own work, never a run's:
// an agent has no way here. The app's list says what to do, this machine's
// owner where Wake may, and GitHub how it stands.
//
// Nothing is remembered in place of those three: as long as a fix is listed,
// each try looks at GitHub anew and says what it finds. So a lost answer, a
// restart or another machine of the same owner never leads to a second merge
// or to a wrong word about the first.
import { type Config, mergesAllowed } from "../config";
import { type NamedCheck, updateChecks } from "../consent";
import { asLiveFixes, type LiveFix, type MergeOutcome } from "../contract-merge";
import { messageOf } from "../log";
import { soon } from "../proc-end";
import { ownTurns } from "../turns";
import type { Asked } from "./asked";
import { CALL_MS } from "./calls";
import { NoAnswer } from "./gh";
import type { GitHub } from "./github";
import type { GitHubUpdates } from "./github-update";
import { type Judged, judge } from "./judge";
import { Lists, type MergePlace, type Watched } from "./lists";
import { fixKey, has, nameOf, notAllowed } from "./named";
import type { Registry } from "./registry";
import { type Found, type Shown, wordsOf } from "./shown";
import { Updates } from "./updates";

export type MergesDeps = {
  github: GitHub;
  /** What a dependency update needs beside it. */
  updates: GitHubUpdates;
  asked: Asked;
  registry: Registry;
  /** Read again before each merge, so taking the consent back holds at once. */
  readConfig: () => Promise<Config>;
  isPaused: () => boolean;
  /** For `wakectl merges` alone: nothing here reads it back. */
  show: (one: Shown) => Promise<void>;
  note: (line: string) => void;
  /** Told when no fix is being looked at or merged any more. */
  onIdle?: () => void;
  now?: () => number;
  /** How long the app has for a call. */
  callMs?: number;
};

const AGAIN_MS = 60_000;
const MOST_AGAIN_MS = 60 * 60_000;
/** How long checks may still run, and GitHub may make up its mind, before the owner hears of it. */
export const WAIT_MS = 2 * 60 * 60_000;
/** Merge calls GitHub refuses by its rules before that is the answer: a base that just moved passes. */
export const MOST_REFUSED = 5;

/** When a fix is looked at again, and what holds it, for as long as it is listed. */
type Tried = {
  after: number;
  tries: number;
  refused: number;
  /** Since when GitHub or its checks have kept it undecided. */
  since: number | null;
};
/**
 * `waits`: nothing went wrong, so the next look is in a minute, however often
 * it was. `ours`: Wake has just merged it, as far as anybody can tell.
 */
type Step = Found & { waits?: true; ours?: true };
/**
 * Why Wake does nothing more about a fix now: `withdrawn` when the app has
 * taken it back and the list last heard doesn't show that yet, `stopped` when
 * its owner has, by pausing Wake or by changing the consent.
 */
type Held = "withdrawn" | "stopped" | { later: string };
/** One look at a fix, by the consent it began with. */
type Look = { one: Watched; fix: LiveFix; key: string; checks: readonly NamedCheck[] };

export class Merges {
  private readonly lists: Lists;
  private readonly tried = new Map<string, Tried>();
  private readonly busy = new Set<string>();
  /** Lines said once, by the fix or the app they are about. */
  private readonly noted = new Set<string>();
  private readonly inTurn = ownTurns();

  private readonly updates: Updates;

  constructor(private readonly o: MergesDeps) {
    this.updates = new Updates(o.updates, o.asked, o.registry, () => this.now());
    this.lists = new Lists({
      once: (about, line) => this.once(about, line),
      heard: (domain) => {
        this.forget(domain);
        this.pump();
      },
    });
  }

  /** No fix is being looked at or merged. */
  get isIdle(): boolean {
    return this.busy.size === 0;
  }

  private now(): number {
    return this.o.now?.() ?? Date.now();
  }

  /** On the listener's tick: asks the places whose owner allows a merge, and no others. */
  look(config: Config, live: ReadonlyMap<string, MergePlace>): void {
    this.lists.look(config, live);
    this.pump();
  }

  /** A fix that is listed again later begins anew. */
  private forget(domain: string): void {
    const listed = this.lists.keys();
    for (const key of this.tried.keys()) {
      if (key.startsWith(`${domain} `) && !listed.has(key)) this.tried.delete(key);
    }
  }

  private once(about: string, line: string): void {
    if (this.noted.has(`${about}\n${line}`)) return;
    this.noted.add(`${about}\n${line}`);
    this.o.note(line);
  }

  private pump(): void {
    if (this.o.isPaused()) return;
    for (const one of this.lists.all()) {
      for (const fix of one.fixes) {
        const key = fixKey(one.domain, fix);
        if (this.busy.has(key) || (this.tried.get(key)?.after ?? 0) > this.now()) continue;
        this.busy.add(key);
        void this.take(one, fix, key)
          .catch((error) => {
            this.once(key, `Could not merge ${nameOf(fix)}: ${messageOf(error)}`);
            return false;
          })
          .then((waits) => this.pause(key, waits))
          .finally(() => {
            this.busy.delete(key);
            if (this.isIdle) this.o.onIdle?.();
          });
      }
    }
  }

  private triedOf(key: string): Tried {
    return this.tried.get(key) ?? { after: 0, tries: 0, refused: 0, since: null };
  }

  /** The next look: in a minute while something is waited for, else later each time. */
  private pause(key: string, waits: boolean): void {
    const before = this.triedOf(key);
    const tries = waits ? 0 : before.tries;
    const wait = Math.min(AGAIN_MS * 2 ** Math.min(tries, 10), MOST_AGAIN_MS);
    this.tried.set(key, { ...before, tries: tries + 1, after: this.now() + wait });
  }

  /** One look and what comes of it; whether something is only waited for. */
  private async take(one: Watched, fix: LiveFix, key: string): Promise<boolean> {
    // One at a time in a repository: a merge moves the base under the next
    // one. The app is told outside that turn, however long it takes to answer.
    const step = await this.inTurn(fix.repo, () => this.settle(one, fix, key));
    if (step === "stopped") return true;
    if (step === "withdrawn") return false;
    const { domain } = one;
    const { repo, pull } = fix;
    this.once(key, `${domain}: ${nameOf(fix)} ${wordsOf(step)}`);
    const { waits = false, ours = false, ...found } = step;
    await this.o.show({ domain, repo, pull, at: this.now(), ...found }).catch((error) => {
      this.once("show", `Could not write down what became of a fix: ${messageOf(error)}`);
    });
    // The app needs to know of a merge Wake made. Anything else is said only while its owner lets it.
    const may = ours || ((await this.consent(domain, fix)) !== null && !this.o.isPaused());
    if (may && "outcome" in found) await this.tell(one, fix, found.outcome, key);
    return waits;
  }

  private async tell(one: Watched, fix: LiveFix, outcome: MergeOutcome, key: string) {
    const taken = await this.answer(one.merges.tell(fix, outcome));
    if (taken) return;
    const about = `what became of ${nameOf(fix)}`;
    this.once(
      `${key} told`,
      taken === null
        ? `${one.domain} hasn't confirmed ${about}; while it lists it, Wake looks again and says so.`
        : `${one.domain} didn't take ${about}: it has another answer, or lists another fix by now.`,
    );
  }

  /** What the app answers, or null when it doesn't in time. */
  private async answer<T>(asked: Promise<T>): Promise<T | null> {
    try {
      return await soon(asked, this.o.callMs ?? CALL_MS, null);
    } catch {
      return null;
    }
  }

  /** Whether the list last heard has this very fix, and nothing here holds Wake back. */
  private wanted(one: Watched, fix: LiveFix): boolean {
    return this.lists.has(one, fix) && !this.o.isPaused();
  }

  /** What has to pass by its owner's consent, beside what GitHub asks for; null without one. */
  private async consent(domain: string, fix: LiveFix): Promise<readonly NamedCheck[] | null> {
    const config = await this.o.readConfig();
    if (fix.rule === "update") return updateChecks(config, domain, fix.repo);
    return mergesAllowed(config, domain, fix.repo) ? [] : null;
  }

  /** The last look before anything changes on GitHub; null when it may. */
  private async held({ one, fix, checks }: Look): Promise<Held | null> {
    // Asked anew: the list last heard can be from before the app took the fix back.
    const listed = await this.answer(one.merges.list().then((v) => asLiveFixes(v).fixes));
    if (!listed) {
      return {
        later: `not merged yet, because ${one.domain} didn't answer whether it is still live`,
      };
    }
    if (!has(listed, fix)) return "withdrawn";
    // Another consent than the one it was judged by: the next look goes by that.
    const now = await this.consent(one.domain, fix);
    return Bun.deepEquals(now, checks) && this.wanted(one, fix) ? null : "stopped";
  }

  /** What GitHub says of it now, by the rule it is listed under. */
  private async judged(look: Look): Promise<Judged | { later: string } | { held: Held }> {
    const { fix, checks } = look;
    const isUpdate = fix.rule === "update";
    const stops = isUpdate ? await this.updates.stops(fix) : null;
    if (stops) return stops;
    const seen = await this.o.github.look(fix);
    if (!isUpdate) return judge(fix, seen);
    return await this.updates.judge(fix, seen, checks, {
      held: () => this.held(look),
      mayList: (pull) => this.lists.mayList(pull),
    });
  }

  /** What became of the fix, or why that isn't known yet. */
  private async settle(
    one: Watched,
    fix: LiveFix,
    key: string,
  ): Promise<Step | "withdrawn" | "stopped"> {
    const { domain } = one;
    if (!this.wanted(one, fix)) return "stopped";
    const checks = await this.consent(domain, fix);
    if (!checks) {
      this.once(key, notAllowed(domain, fix));
      return "stopped";
    }
    const look: Look = { one, fix, key, checks };
    const step = await this.tryIt(look);
    // A refusal may end it, so it has to hold by what the app and the owner say now.
    const isRefused = typeof step === "object" && "outcome" in step && !step.outcome.merged;
    return (isRefused ? await this.held(look) : null) ?? step;
  }

  /** Merges it when it may be, and says what became of it. */
  private async tryIt(look: Look): Promise<Step | "withdrawn" | "stopped"> {
    const { fix, key } = look;
    try {
      const judged = await this.judged(look);
      if (!("merge" in judged)) return this.found(judged, key);
      const held = await this.held(look);
      if (held !== null) return held;
      const made = await this.o.github.merge(fix, judged.merge);
      if ("commit" in made) return { outcome: { merged: true, commit: made.commit }, ours: true };
      // Refused, or the answer got lost: only what GitHub has now says which.
      const now = await this.judged(look);
      if (!("merge" in now)) {
        const step = this.found(now, key);
        if (typeof step === "string" || !("outcome" in step)) return step;
        const ours = made.refused === "unsure" && step.outcome.merged;
        return ours ? { ...step, ours } : step;
      }
      if (made.refused === "rights") return { outcome: { merged: false, why: "rights" } };
      const tried = this.triedOf(key);
      const refused = tried.refused + (made.refused === "rules" ? 1 : 0);
      this.tried.set(key, { ...tried, refused });
      if (refused >= MOST_REFUSED) return { outcome: { merged: false, why: "checks" } };
      return { later: `not merged yet, because GitHub didn't do it when asked: ${made.says}` };
    } catch (error) {
      if (!(error instanceof NoAnswer)) throw error;
      return { later: `not known yet: ${messageOf(error)}` };
    }
  }

  /** A verdict that may still change waits for a while; any other is the answer. */
  private found(
    judged: Exclude<Judged, { merge: unknown }> | { later: string } | { held: Held },
    key: string,
  ): Step | Exclude<Held, object> {
    if ("held" in judged) return judged.held;
    if ("outcome" in judged || "later" in judged) return judged;
    if ("rule" in judged) {
      return {
        later: `not merged yet, because this branch has a rule Wake doesn't know: ${judged.rule}`,
      };
    }
    const tried = this.triedOf(key);
    const since = tried.since ?? this.now();
    this.tried.set(key, { ...tried, since });
    if (this.now() - since >= WAIT_MS) return { outcome: { merged: false, why: "checks" } };
    const why = judged.wait === "checks" ? "its checks still run" : "GitHub is still looking at it";
    return { later: `not merged yet, because ${why}`, waits: true };
  }
}
