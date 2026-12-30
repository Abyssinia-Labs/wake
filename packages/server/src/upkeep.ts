// What ends summonses nobody else will, and deletes what is done with: a
// forgotten place's claims, a revoked agent's everything, and the sweep a
// host runs on a timer. Every read is an indexed range of rows that need
// the change, a batch at a time, so a sweep with nothing to do reads
// nothing, and a row it changes leaves the range it was found in.
import {
  ASK_MS,
  CODE_KEEP_MS,
  ENDED_KEEP_MS,
  FORGOTTEN_KEEP_MS,
  INCIDENT_OPEN_MS,
  LEASE_MS,
  OPEN_MS,
  overdue,
  PLACE_FORGOTTEN,
  REVOKED,
  WAITING_LEASE_MS,
} from "./deadlines";
import type { State, SummonsPatch, SummonsRow, SweepTarget } from "./store";
import { tell, type WakeContext } from "./wire";

/** Rows a sweep reads at most, per kind of work. */
export const BATCH = 100;

/** Ends one live summons with `patch`, if it is still in the state it was read in. */
export async function end(
  c: WakeContext,
  row: SummonsRow,
  patch: SummonsPatch,
  unchanged = false,
): Promise<SummonsRow | null> {
  // For a deadline: only if nothing changed it since it was read, so a run's
  // word that lands in between keeps its claim.
  const at = unchanged ? row.updatedAt : undefined;
  const ended = await c.store.moveSummons(row.id, [row.state], patch, undefined, at);
  if (!ended) return null;
  c.changes.publish(row.agent);
  if (row.state === "claimed") await tell(c.hooks?.finished, ended);
  await tell(c.hooks?.ended, ended);
  return ended;
}

/** A forgotten place's runs fail: nothing will finish them now. */
export async function releasePlace(c: WakeContext, place: string, reason = PLACE_FORGOTTEN) {
  const now = c.now();
  for (;;) {
    const rows = await c.store.claimedBy(place, BATCH);
    for (const row of rows) {
      await end(c, row, { state: "failed", reason, finishedAt: now, updatedAt: now });
    }
    if (rows.length < BATCH) return;
  }
}

/** Revoked for good: no code pairs, no key opens, nothing waits or runs. */
export async function revokeAgent(c: WakeContext, agent: string): Promise<void> {
  const now = c.now();
  await c.store.revoke(agent, now);
  await c.store.retireAgent(agent, now);
  const ends: [State, SummonsPatch][] = [
    ["asking", { state: "dropped", reason: REVOKED, updatedAt: now }],
    ["open", { state: "dropped", reason: REVOKED, updatedAt: now }],
    ["claimed", { state: "failed", reason: REVOKED, finishedAt: now, updatedAt: now }],
  ];
  for (const [state, patch] of ends) {
    for (;;) {
      const rows = await c.store.summonsesOf(agent, state, BATCH);
      for (const row of rows) await end(c, row, patch);
      if (rows.length < BATCH) break;
    }
  }
  c.changes.publish(agent);
}

/**
 * One pass of upkeep: live summonses past their deadline end, and codes,
 * rate-limit windows, forgotten places and devices, and long-ended
 * summonses are deleted, at most `BATCH` of each. `done` is false while
 * any kind had a full batch: call again.
 */
export async function sweep(c: WakeContext): Promise<{ changed: number; done: boolean }> {
  const now = c.now();
  let changed = 0;
  let full = false;
  const stale: [State, number, boolean | undefined][] = [
    ["claimed", now - LEASE_MS, false],
    ["claimed", now - WAITING_LEASE_MS, true],
    ["asking", now - ASK_MS, undefined],
    ["open", now - OPEN_MS, undefined],
  ];
  const reads = [
    () => c.store.staleIncidents(now - INCIDENT_OPEN_MS, BATCH),
    ...stale.map(
      ([state, before, waiting]) =>
        () =>
          c.store.staleSummonses(state, before, BATCH, waiting),
    ),
  ];
  for (const read of reads) {
    const rows = await read();
    for (const row of rows) {
      const patch = overdue(row, now);
      if (patch && (await end(c, row, patch, true))) changed += 1;
    }
    full ||= rows.length === BATCH;
  }
  const deletes: [SweepTarget, number][] = [
    ["codes", now - CODE_KEEP_MS],
    ["watchCodes", now - CODE_KEEP_MS],
    // A window is done with once the hour that holds it is out.
    ["limits", now - 3_600_000],
    ["places", now - FORGOTTEN_KEEP_MS],
    ["devices", now - FORGOTTEN_KEEP_MS],
    ["summonses", now - ENDED_KEEP_MS],
  ];
  for (const [target, before] of deletes) {
    const gone = await c.store.sweepDelete(target, before, BATCH);
    changed += gone;
    full ||= gone === BATCH;
  }
  return { changed, done: !full };
}
