// Which summons to claim next, across every paired app: incidents first,
// then oldest first, at most `maxRuns` at once, none while paused. Ordinary
// runs leave a slot free once incidents may start here (incidents.ts), and
// incidents always leave one to them. With a single slot they take turns.
// Each claim races every other place of the same agent (the pattern's third
// principle); a lost race is not an error, it is someone else's run.
import type { Claim, Outcome, Run, RunReport, Summons } from "./contract";
import type { AnyProof, Taken } from "./contract-prove";
import { type Ledger, memoryLedger } from "./daily-ledger";
import { reasonFor } from "./errors";
import { messageOf } from "./log";

export type Place = {
  domain: string;
  claim(id: string): Promise<Claim>;
  finish(outcome: Outcome): Promise<void>;
  /** `wake:started`; false when the app doesn't serve it, so the agent says it instead. */
  started(id: string, run: RunReport): Promise<boolean>;
  /** `wake:waiting`, with no word of the question; false when the app doesn't serve it. */
  waiting(id: string, waiting: boolean): Promise<boolean>;
  /** `wake:prove`; null when the app doesn't serve it or couldn't be reached. */
  prove(id: string, proof: AnyProof, signal?: AbortSignal): Promise<Taken | null>;
  /** Sends a picture for such a proof: the app's id for it, or null when it took none. */
  picture(id: string, jpeg: Uint8Array, signal: AbortSignal): Promise<string | null>;
};

export type Work = (place: Place, summons: Summons, run: Run) => Promise<Outcome>;

export type IncidentRules = {
  is: (summons: Summons) => boolean;
  /** Slots an ordinary run may not take. */
  slots: () => number;
  /** Incident runs one app may start in a day, counted apart from its others. */
  perAppPerDay: () => number;
  /** Why this machine won't run it, in words for the app; null when it will. */
  refusal: (domain: string, summons: Summons) => string | null;
  /** How long a refusal waits, so another machine of the agent's that would run it claims it first. */
  refuseAfterMs?: number;
};

export type SchedulerOptions = {
  /** Asked before each claim, so `wakectl limits runs` takes without a restart. */
  maxRuns: () => number;
  isPaused: () => boolean;
  work: Work;
  note: (line: string) => void;
  now?: () => number;
  /** How long a claim that failed to reach the app waits before another try. */
  retryMs?: number;
  /** Waits between tries to report an outcome. */
  finishBackoffMs?: number[];
  /** Runs one app may start in a day; unlimited when absent. */
  perAppPerDay?: () => number;
  /** What sets incidents apart (incidents.ts); without it every summons is ordinary. */
  incidents?: IncidentRules;
  /** Told when the last thing under way here has ended, before anything else is claimed. */
  onIdle?: () => void;
  /** Where the day's count is kept (daily-ledger.ts); in memory when absent. */
  ledger?: Ledger;
};

/** The app a place is for: its domain, whichever of its agents. */
const appOf = (domain: string): string => domain.split("/")[0] ?? domain;

/** What a day's runs are counted under: an app's incidents apart from the rest of its runs. */
const countOf = (domain: string, urgent: boolean): string =>
  urgent ? `${appOf(domain)}#incidents` : appOf(domain);

/** Longer than the 30 seconds between two looks of a Wake that has to poll. */
const REFUSE_AFTER_MS = 90_000;

const keyOf = (domain: string, id: string): string => `${domain}\u0000${id}`;

export class Scheduler {
  private readonly lists = new Map<string, { place: Place; summonses: Summons[] }>();
  private readonly busy = new Set<string>();
  /** Lost or finished here: never claimed again until the app stops listing it. */
  private readonly passed = new Set<string>();
  private readonly retryAt = new Map<string, number>();
  /** Incidents this machine will refuse, waiting for another machine to take them. */
  private readonly refusing = new Set<string>();
  /** The last run that began here was an incident's. */
  private lastUrgent = false;
  private running = 0;
  private ordinary = 0;
  /** The day's count of each app's runs (the 2026-12-03 review, C8). */
  private readonly ledger: Ledger;
  private readonly capped = new Set<string>();
  /** The count couldn't be read or kept, which is said once until it can. */
  private uncounted = false;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly o: SchedulerOptions) {
    this.ledger = o.ledger ?? memoryLedger();
  }

  get active(): number {
    return this.running;
  }

  /** Nothing is being claimed, refused, run or reported. */
  get isIdle(): boolean {
    return this.busy.size === 0;
  }

  /** The app's latest list for one place, from its subscription. */
  offer(place: Place, summonses: Summons[]): void {
    const listed = new Set(summonses.map((s) => keyOf(place.domain, s.id)));
    const prefix = keyOf(place.domain, "");
    for (const key of [...this.passed, ...this.retryAt.keys(), ...this.refusing]) {
      if (key.startsWith(prefix) && !listed.has(key)) {
        this.passed.delete(key);
        this.retryAt.delete(key);
        this.refusing.delete(key);
      }
    }
    this.lists.set(place.domain, { place, summonses });
    this.pump();
  }

  drop(domain: string): void {
    this.lists.delete(domain);
  }

  /** Look again: after a resume, or on the listener's tick. */
  poke(): void {
    this.pump();
  }

  private pump(): void {
    if (this.o.isPaused()) return;
    const now = this.o.now?.() ?? Date.now();
    const rules = this.o.incidents;
    // With one slot they take turns: after an incident, other work that waits goes first, oldest first.
    const first = this.o.maxRuns() < 2 && this.lastUrgent ? -1 : 1;
    const queue = [...this.lists.values()]
      .flatMap(({ place, summonses }) =>
        summonses.map((summons) => ({ place, summons, urgent: rules?.is(summons) ?? false })),
      )
      .sort((a, b) => first * (Number(b.urgent) - Number(a.urgent)) || a.summons.at - b.summons.at);
    // Asked once a pass: with fifty waiting, a full day would be read fifty times.
    const full = new Set<string>();
    for (const { place, summons, urgent } of queue) {
      const key = keyOf(place.domain, summons.id);
      if (this.busy.has(key) || this.passed.has(key)) continue;
      if ((this.retryAt.get(key) ?? 0) > now) continue;
      const refusal = urgent ? rules?.refusal(place.domain, summons) : null;
      if (refusal) {
        // It takes no slot, so the app hears it however busy this machine is.
        this.refuse(place, summons, key, refusal);
        continue;
      }
      const count = countOf(place.domain, urgent);
      if (!this.hasRoom(urgent) || full.has(count)) continue;
      // Counted as it is tried, so a burst can't slip past; given back if the claim isn't won.
      if (!this.counted(place.domain, urgent, now)) {
        full.add(count);
        continue;
      }
      this.busy.add(key);
      this.running += 1;
      if (!urgent) this.ordinary += 1;
      void this.take(place, summons, key, now, urgent);
    }
  }

  private hasRoom(urgent: boolean): boolean {
    const most = this.o.maxRuns();
    if (this.running >= most) return false;
    if (!urgent) return this.ordinary < most - (this.o.incidents?.slots() ?? 0);
    // However many incidents there are, other work goes on, one at a time at least. With two
    // runs at most that is one incident at once, which the try of a test account counts on too
    // (prove/accounts.ts): two checks at once could send the same one twice.
    return most < 2 || this.running - this.ordinary < most - 1;
  }

  /** Claims an incident only to say why it won't run here, once other machines had their chance. */
  private refuse(place: Place, summons: Summons, key: string, reason: string): void {
    if (!this.refusing.has(key)) {
      this.refusing.add(key);
      this.later(key, this.o.incidents?.refuseAfterMs ?? REFUSE_AFTER_MS);
      return;
    }
    this.busy.add(key);
    void (async () => {
      try {
        const claim = await place.claim(summons.id);
        this.passed.add(key);
        if (!claim.claimed) return;
        await this.finish(
          place,
          { id: summons.id, outcome: "failed", reason: reason.slice(0, 300) },
          summons.target.ref,
        );
      } catch (error) {
        this.later(key);
        this.o.note(
          `Could not refuse ${summons.target.ref} on ${place.domain}: ${messageOf(error)}`,
        );
      } finally {
        this.busy.delete(key);
        if (this.isIdle) this.o.onIdle?.();
      }
    })();
  }

  private async take(
    place: Place,
    summons: Summons,
    key: string,
    at: number,
    urgent: boolean,
  ): Promise<void> {
    const giveBack = (): void => {
      try {
        this.ledger.giveBack(countOf(place.domain, urgent), at);
      } catch (error) {
        // One run too many is counted for the day: the safe way to be wrong.
        this.o.note(`Could not uncount a run on ${place.domain}: ${messageOf(error)}`);
      }
    };
    try {
      let claim: Claim;
      try {
        claim = await place.claim(summons.id);
      } catch (error) {
        giveBack();
        this.later(key);
        this.o.note(
          `Could not claim ${summons.target.ref} on ${place.domain}: ${messageOf(error)}`,
        );
        return;
      }
      if (!claim.claimed) {
        giveBack();
        this.passed.add(key);
        return;
      }
      this.retryAt.delete(key);
      this.lastUrgent = urgent;
      this.o.note(`Claimed ${summons.target.ref} on ${place.domain} (${summons.kind}).`);
      const outcome = await this.o.work(place, summons, claim.run).catch((error): Outcome => {
        // The detail stays here; the app is told only what is safe to show.
        this.o.note(`${summons.target.ref} failed: ${messageOf(error)}`);
        return { id: summons.id, outcome: "failed", reason: reasonFor(error) };
      });
      this.passed.add(key);
      await this.finish(place, outcome, summons.target.ref);
    } finally {
      this.running -= 1;
      if (!urgent) this.ordinary -= 1;
      this.busy.delete(key);
      if (this.isIdle) this.o.onIdle?.();
      this.pump();
    }
  }

  /**
   * Counts one more run of the app's for the day, unless it has had its
   * most: an app the person paired can't spend all of their agent's quota,
   * nor fill the disk with worktrees. A count that can't be read or kept
   * starts nothing, or the limit would be none.
   */
  private counted(domain: string, urgent: boolean, now: number): boolean {
    const most = (urgent ? this.o.incidents?.perAppPerDay : this.o.perAppPerDay)?.();
    const app = countOf(domain, urgent);
    let taken: boolean;
    try {
      taken = this.ledger.take(app, now, most ?? Number.POSITIVE_INFINITY);
      this.uncounted = false;
    } catch (error) {
      if (!this.uncounted) {
        this.o.note(`No run starts: the day's run count failed. ${messageOf(error)}`);
      }
      this.uncounted = true;
      return false;
    }
    if (taken) {
      this.capped.delete(app);
    } else if (!this.capped.has(app)) {
      this.capped.add(app);
      this.o.note(
        `${appOf(domain)} has started ${most} ${urgent ? "incident runs" : "runs"} in a day, its most; it waits (wakectl limits).`,
      );
    }
    return taken;
  }

  private later(key: string, wait: number = this.o.retryMs ?? 60_000): void {
    this.retryAt.set(key, (this.o.now?.() ?? Date.now()) + wait);
    if (this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      this.pump();
    }, wait);
    this.retryTimer.unref?.();
  }

  private async finish(place: Place, outcome: Outcome, ref: string): Promise<void> {
    const waits = this.o.finishBackoffMs ?? [2_000, 10_000, 60_000];
    for (let attempt = 0; ; attempt += 1) {
      try {
        await place.finish(outcome);
        this.o.note(
          `Finished ${ref} on ${place.domain}: ${outcome.outcome}${outcome.reason ? ` (${outcome.reason})` : ""}.`,
        );
        return;
      } catch (error) {
        const wait = waits[attempt];
        if (wait === undefined) {
          this.o.note(`Could not report ${ref} on ${place.domain}: ${messageOf(error)}`);
          return;
        }
        await Bun.sleep(wait);
      }
    }
  }
}
