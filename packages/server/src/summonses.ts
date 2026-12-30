// What the host does with summonses (the spec's "A summons's life"): make
// one when a person asks, and settle the waiting ones that stop being
// wanted. Each reads only the subject's live summonses, by index, however
// long its history; apart from wake.ts so the class stays the rules.
import { overdue } from "./deadlines";
import { WakeError } from "./errors";
import { incidentInfo, isIncident } from "./incidents";
import { checkSummons } from "./shape";
import type { State, Target } from "./store";
import { end } from "./upkeep";
import { tell, type WakeContext } from "./wire";

export type SummonArgs = {
  agent: string;
  owner: string;
  askedBy: string;
  askerName?: string;
  scope?: string;
  subject: string;
  kind: string;
  target: Target;
  repo?: string;
  branch?: string;
  /** An incident's alone: see incidents.ts, and the spec's "Incidents". */
  commit?: string;
  base?: string;
  staging?: string;
  tools?: string[];
  prompt: string;
};

export type SettleArgs = {
  subject: string;
  agent?: string;
  kind?: string;
  state: "done" | "dropped";
  reason: string;
};

const WAITING: readonly State[] = ["asking", "open"];

export async function summon(c: WakeContext, o: SummonArgs): Promise<string> {
  checkSummons(o);
  // Revoked for good: nothing it is asked runs, so nothing is made to wait.
  if (await c.store.isRevoked(o.agent)) throw new WakeError("AGENT_UNAVAILABLE");
  if (isIncident(o.kind)) {
    // Its owner consented beforehand, so it never waits for a yes, and nobody else can ask for one.
    if (o.askedBy !== o.owner) throw new WakeError("INVALID_SUMMONS", "askedBy is the owner");
    const places = await c.store.placesOf(o.agent);
    if (!places.some((place) => place.incidentsAt !== undefined)) {
      throw new WakeError("NO_INCIDENT_PLACE");
    }
  }
  const now = c.now();
  for (const live of await c.store.liveAbout(o.subject, o.agent)) {
    // A claim whose machine went quiet, or an ask nobody took, blocks nothing.
    // Unless its run spoke up since it was read: then it is joined.
    const late = overdue(live, now);
    if (late && (await end(c, live, late, true))) continue;
    // The owner asking again is the yes a waiting one needed; anything else changes nothing.
    if (live.state === "asking" && o.askedBy === live.owner) {
      await c.store.moveSummons(live.id, ["asking"], {
        state: "open",
        openedAt: now,
        updatedAt: now,
      });
      c.changes.publish(live.agent);
    }
    return live.id;
  }
  const id = crypto.randomUUID();
  const { commit: _c, base: _b, staging: _s, tools: _t, ...rest } = o;
  const incident = incidentInfo(o);
  const opens = o.askedBy === o.owner;
  await c.store.insertSummons({
    id,
    ...rest,
    ...(incident ? { incident } : {}),
    state: opens ? "open" : "asking",
    at: now,
    updatedAt: now,
    ...(opens ? { openedAt: now } : {}),
  });
  // An ask too: places don't see it, but the owner's devices do.
  c.changes.publish(o.agent);
  return id;
}

export async function settle(c: WakeContext, o: SettleArgs): Promise<number> {
  const now = c.now();
  let ended = 0;
  for (const row of await c.store.liveAbout(o.subject, o.agent)) {
    if (!WAITING.includes(row.state) || (o.kind !== undefined && row.kind !== o.kind)) continue;
    const moved = await c.store.moveSummons(row.id, WAITING, {
      // Only its own run answers a check, so the host ends one without an answer.
      state: row.kind === "incident-check" ? "dropped" : o.state,
      reason: o.reason.slice(0, 300),
      updatedAt: now,
    });
    if (moved) {
      ended += 1;
      c.changes.publish(row.agent);
      await tell(c.hooks?.ended, moved);
    }
  }
  return ended;
}
