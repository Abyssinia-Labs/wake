// How long anything may wait (the spec's "A summons's life"), and how long
// what is done with is kept. Nothing waits for ever: a claim whose machine
// went quiet fails, an ask nobody answers and an open summons nobody takes
// are dropped, each with a reason people read. The same numbers as
// `@abyssinia-labs/wake-server`'s.
import type { Infer } from "convex/values";
import type { Doc } from "./_generated/dataModel.js";
import type { Ended } from "./ends.js";
import { hasIncident } from "./incidents.js";
import type { lapsed } from "./schema.js";

export type Lapse = Infer<typeof lapsed>;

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
/** A summons done, failed or dropped is deleted this long after it ended. */
export const ENDED_KEEP_MS = 90 * DAY;

export const QUIET = "No word from the machine in 24 hours.";
export const QUIET_WAITING = "No word from the machine in 7 days.";
export const UNANSWERED = "Nobody answered in 7 days.";
export const UNTAKEN = "No machine took it in 7 days.";
export const INCIDENT_UNTAKEN =
  "No machine that takes incidents claimed it in an hour. Is Wake running and up to date?";
export const PLACE_FORGOTTEN = "The machine was forgotten.";

/**
 * When a live summons's wait ends: `updatedAt` is its clock, moved by the
 * ask, the yes, the claim and each word from its run. Null for an ended one.
 */
export function deadlineOf(row: Doc<"summonses">): number | null {
  if (row.state === "claimed") {
    return row.updatedAt + (row.waiting ? WAITING_LEASE_MS : LEASE_MS);
  }
  if (row.state === "asking") return row.updatedAt + ASK_MS;
  if (row.state === "open") return row.updatedAt + (hasIncident(row) ? INCIDENT_OPEN_MS : OPEN_MS);
  return null;
}

/** How a live summons past its deadline ends, and which wait it was. */
export function endingOf(row: Doc<"summonses">): {
  state: Ended;
  reason: string;
  lapsed: Lapse;
} {
  if (row.state === "claimed") {
    return row.waiting
      ? { state: "failed", reason: QUIET_WAITING, lapsed: "quietWaiting" }
      : { state: "failed", reason: QUIET, lapsed: "quiet" };
  }
  if (hasIncident(row)) {
    return { state: "failed", reason: INCIDENT_UNTAKEN, lapsed: "incidentUntaken" };
  }
  return row.state === "asking"
    ? { state: "dropped", reason: UNANSWERED, lapsed: "unanswered" }
    : { state: "dropped", reason: UNTAKEN, lapsed: "untaken" };
}
