// The day's run counts (scheduler.ts), in a file so a restart or an update
// doesn't reset them (the PR 68 review, C8), and each counted there before
// its run is claimed.
import { type Counts, changeCounts } from "./counts";

const DAY_MS = 24 * 60 * 60_000;

/** How many runs each name started in the last day. Both throw when the count can't be read or kept. */
export type Ledger = {
  /** Counts a run at `at`; false, and uncounted, once `most` started in the day before it. */
  take(name: string, at: number, most: number): boolean;
  /** Uncounts one that didn't start after all. */
  giveBack(name: string, at: number): void;
};

/** The rule itself, on whatever keeps the counts. */
function ledgerOn(change: (one: (counts: Counts) => Counts | null) => void): Ledger {
  return {
    take: (name, at, most) => {
      let taken = false;
      change((counts) => {
        const kept: Counts = {};
        for (const [other, times] of Object.entries(counts)) {
          const recent = times.filter((time) => time > at - DAY_MS);
          if (recent.length > 0) kept[other] = recent;
        }
        const mine = kept[name] ?? [];
        if (mine.length >= most) return null;
        taken = true;
        return { ...kept, [name]: [...mine, at] };
      });
      return taken;
    },
    giveBack: (name, at) =>
      change((counts) => {
        const times = counts[name] ?? [];
        const i = times.indexOf(at);
        return i === -1 ? null : { ...counts, [name]: times.filter((_, j) => j !== i) };
      }),
  };
}

export function dailyLedger(file: string): Ledger {
  return ledgerOn((one) => changeCounts(file, one));
}

/** Kept in memory alone, for a scheduler that is given no file. */
export function memoryLedger(): Ledger {
  let counts: Counts = {};
  return ledgerOn((one) => {
    counts = one(counts) ?? counts;
  });
}
