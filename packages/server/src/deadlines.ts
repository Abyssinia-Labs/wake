// How long anything may wait (the spec's "A summons's life"), and how long
// what is done with is kept. Nothing waits for ever: a claim whose machine
// went quiet fails, an ask nobody answers and an open summons nobody takes
// are dropped, each with a reason people read. The same numbers as the
// Convex component's.
import { isIncident } from "./incidents";
import type { SummonsPatch, SummonsRow } from "./store";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** A claimed run with no word from its machine (claim, started, waiting) this long fails. */
export const LEASE_MS = DAY;
/** The same while its run waits on its owner, who may take a while to answer. */
export const WAITING_LEASE_MS = 7 * DAY;
/** An ask the owner hasn't answered this long is dropped. */
export const ASK_MS = 7 * DAY;
/** An open summons no machine has claimed this long is dropped. */
export const OPEN_MS = 7 * DAY;

/** An open incident no machine has claimed this long fails: a fix that starts days later helps nobody. */
export const INCIDENT_OPEN_MS = HOUR;

/** A pair or watch code is deleted this long after it expires. */
export const CODE_KEEP_MS = HOUR;
/** A forgotten place or device is deleted this long after. */
export const FORGOTTEN_KEEP_MS = 30 * DAY;
/** A summons done, failed or dropped is deleted this long after its last change. */
export const ENDED_KEEP_MS = 90 * DAY;

export const QUIET = "No word from the machine in 24 hours.";
export const QUIET_WAITING = "No word from the machine in 7 days.";
export const UNANSWERED = "Nobody answered in 7 days.";
export const UNTAKEN = "No machine took it in 7 days.";
export const INCIDENT_UNTAKEN =
  "No machine that takes incidents claimed it in an hour. Is Wake running and up to date?";
export const PLACE_FORGOTTEN = "The machine was forgotten.";
export const REVOKED = "The agent was revoked.";

/** How a live summons ends now, if it is past its deadline; null while it may still wait. */
export function overdue(row: SummonsRow, now: number): SummonsPatch | null {
  const quiet = now - row.updatedAt;
  if (row.state === "claimed") {
    const waits = row.waiting === true;
    if (quiet <= (waits ? WAITING_LEASE_MS : LEASE_MS)) return null;
    return {
      state: "failed",
      reason: waits ? QUIET_WAITING : QUIET,
      finishedAt: now,
      updatedAt: now,
    };
  }
  if (row.state === "asking" && quiet > ASK_MS) {
    return { state: "dropped", reason: UNANSWERED, updatedAt: now };
  }
  if (row.state === "open" && isIncident(row.kind)) {
    if (quiet <= INCIDENT_OPEN_MS) return null;
    return { state: "failed", reason: INCIDENT_UNTAKEN, finishedAt: now, updatedAt: now };
  }
  if (row.state === "open" && now - (row.openedAt ?? row.updatedAt) > OPEN_MS) {
    return { state: "dropped", reason: UNTAKEN, updatedAt: now };
  }
  return null;
}
