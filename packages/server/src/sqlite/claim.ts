// The claim as a condition in the app's own SQL. What the app stores for a
// running summons (a check's proof, `onProof`) must not land once the run
// has ended, and only the statement that stores it can be sure of that.
import { type SQL, sql } from "drizzle-orm";
import type { SummonsRow } from "../store";
import { wakeSummonses } from "./schema";

/**
 * True while the summons is still claimed by the place that had it: for the
 * `where` of an `insert … select` in the same database. SQLite writes one
 * statement at a time, so a finish comes whole before it or after it.
 */
export function claimHeld(check: Pick<SummonsRow, "id" | "place">): SQL<boolean> {
  const { id, place, state } = wakeSummonses;
  return sql`exists (select 1 from ${wakeSummonses} where ${id} = ${check.id} and ${state} = 'claimed' and ${place} = ${check.place ?? ""})`;
}
