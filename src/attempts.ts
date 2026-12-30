// How many runs each incident has had on this machine, kept across restarts:
// two and no more (WAK-31), so a fix that doesn't work reaches a person
// instead of a third try. A count that can't be read refuses the run.
import { type Counts, changeCounts, readCounts } from "./counts";
import { Shareable } from "./errors";

/** Past this an incident's count is dropped: the app has long closed it. */
const KEEP_MS = 90 * 24 * 60 * 60_000;

function unreadable(): Shareable {
  return new Shareable(
    "Wake couldn't read how many attempts this incident has had, so it won't start another.",
  );
}

/** Counts a run of `key` that is about to start: which one it is, or null when it has had `most`. */
export function takeAttempt(file: string, key: string, most: number, now: number): number | null {
  let attempt: number | null = null;
  try {
    changeCounts(file, (counts) => {
      const before = counts[key] ?? [];
      if (before.length >= most) return null;
      attempt = before.length + 1;
      const next: Counts = { [key]: [...before, now] };
      for (const [other, times] of Object.entries(counts)) {
        if (other !== key && times.some((at) => at > now - KEEP_MS)) next[other] = times;
      }
      return next;
    });
  } catch {
    throw unreadable();
  }
  return attempt;
}

/** Takes back the last attempt counted for `key`: no agent started after all. */
export function giveAttemptBack(file: string, key: string): void {
  try {
    changeCounts(file, (counts) => ({ ...counts, [key]: (counts[key] ?? []).slice(0, -1) }));
  } catch {
    // It stays counted: the safe way to be wrong.
  }
}

/** How many runs `key` has had, for refusing one before anything is made for it. */
export function attemptsMade(file: string, key: string): number {
  try {
    return readCounts(file)[key]?.length ?? 0;
  } catch {
    throw unreadable();
  }
}
