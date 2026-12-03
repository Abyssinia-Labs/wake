// The summonses read back for people, in three cuts: where one was made
// (`forSubject`), a person's runs (`forOwner`), and a tenant's audit
// (`forScope`). Apart from wake.ts so the class stays the rules.
import type { SummonsRow, WakeStore } from "./store";
import { type SummonsView, viewOf } from "./views";

const LIVE: readonly string[] = ["asking", "open", "claimed"];

/** The later of two rows about one subject: by last change, then when it was made, then id. */
function later(a: SummonsRow, b: SummonsRow): boolean {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt;
  if (a.at !== b.at) return a.at > b.at;
  return a.id > b.id;
}

/**
 * Each agent's latest summons about `subject`: its live one whenever it has
 * one (one live per agent per subject), however many ended ones share its
 * millisecond or crowd the newest 200; else its newest ended one.
 */
export async function forSubject(
  store: WakeStore,
  subject: string,
  now: number,
): Promise<SummonsView[]> {
  const [live, recent] = await Promise.all([
    store.liveAbout(subject),
    store.summonsesAbout(subject),
  ]);
  const latest = new Map<string, SummonsRow>();
  for (const row of live) latest.set(row.agent, row);
  for (const row of recent) {
    const seen = latest.get(row.agent);
    if (seen && LIVE.includes(seen.state)) continue;
    if (!seen || later(row, seen)) latest.set(row.agent, row);
  }
  return [...latest.values()].map((row) => viewOf(row, now));
}

/** A person's agents' summonses, newest first, without the dropped: nothing ran. */
export async function forOwner(
  store: WakeStore,
  o: { owner: string; scope?: string; limit?: number },
  now: number,
): Promise<SummonsView[]> {
  const limit = Math.max(1, Math.min(o.limit ?? 20, 50));
  return (await store.summonsesOwnedBy(o.owner, 500))
    .filter((row) => row.state !== "dropped" && (o.scope === undefined || row.scope === o.scope))
    .slice(0, limit)
    .map((row) => viewOf(row, now));
}

/** A tenant's summonses in every state, newest first, at most `limit` (50; 200 at most). */
export async function forScope(
  store: WakeStore,
  o: { scope: string; limit?: number },
  now: number,
): Promise<SummonsView[]> {
  const limit = Math.max(1, Math.min(o.limit ?? 50, 200));
  return (await store.summonsesInScope(o.scope, limit)).map((row) => viewOf(row, now));
}
