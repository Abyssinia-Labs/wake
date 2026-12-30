// The calls Wake makes (the spec's "The functions" and "The HTTP
// transport"), each with the place key: wake:pending, claim, started,
// finish, waiting and prove. Each finds the place by its key's hash and answers
// for that place's agent only; a key that opens nothing, or whose agent
// was revoked, is UNPAIRED.
import type { Changes } from "./changes";
import { overdue } from "./deadlines";
import { WakeError } from "./errors";
import { isIncident, outcomeOf } from "./incidents";
import { hashSecret, KEY_SHAPE } from "./keys";
import type { Limits } from "./limits";
import { type Proof, type ProofTaken, proofFor, type RequestProof } from "./proof";
import { cleanReason, type Inclusion, isRunReport } from "./shape";
import type { PlaceRow, SummonsRow, Tool, WakeStore } from "./store";
import { end } from "./upkeep";
import { type PendingSummons, pendingOf } from "./views";

/**
 * What the host hears as a run goes, to show it where it was asked (a
 * comment on a GitHub issue, say). Called after the change is kept, and
 * awaited; a hook that throws is ignored, so Wake's call still succeeds.
 * `finished` is told of a run that ended without Wake's word too (its
 * machine went quiet, or was forgotten).
 */
export type WakeHooks = {
  started?: (summons: SummonsRow) => void | Promise<void>;
  /** A claimed run ended: its place's finish, a lease, a forgotten place, a revoke. */
  finished?: (summons: SummonsRow) => void | Promise<void>;
  /**
   * Any summons ended, whatever ended it: a finish, `settle`, the owner's
   * no, a deadline, a forgotten place, a revoke. Keep your own record of it
   * (a task's "live") in step here.
   */
  ended?: (summons: SummonsRow) => void | Promise<void>;
};

/** What an agent's plan includes: devices that watch, and alerts sent to them. */
export type Plan = { devices: Inclusion; alerts: Inclusion };
/** Whose plan: the agent a device watches, its owner, and its scope when it has one. */
export type WatchedAgent = { agent: string; owner: string; scope?: string };
/** The host's say on an agent's plan, asked at each watch call; without it, everything is included. */
export type PlanHook = (watched: WatchedAgent) => Plan | Promise<Plan>;

/** Whether the host has the proof now, the run ended before it could, or it has another one of that run. */
export type ProofKept = "kept" | "over" | "other_proof";
/**
 * The host's part of `wake:prove`: keep what a check's machine saw beside
 * the check, as text for people. The check can end while this runs, so
 * store the proof in one statement or transaction with the check of the
 * claim (`claimHeld`, from `/drizzle` or `/sqlite`), or a proof turns up on
 * a run its app has already judged. A run has one proof: answer "kept" for
 * the same one again (`sameProof`), and "other_proof" for another. One that
 * throws takes nothing, and Wake tries again.
 */
export type ProofHook = (check: SummonsRow, proof: Proof) => ProofKept | Promise<ProofKept>;
/** The same for what a check's machine got from staging: a run has one of each kind. */
export type RequestProofHook = (
  check: SummonsRow,
  proof: RequestProof,
) => ProofKept | Promise<ProofKept>;

export type WakeContext = {
  app: string;
  store: WakeStore;
  changes: Changes;
  now: () => number;
  /** The rate limits on pair, watch and forget; null for none. */
  limits: Limits | null;
  hooks?: WakeHooks;
  plan?: PlanHook;
  onProof?: ProofHook;
  onRequestProof?: RequestProofHook;
};

export async function tell(
  hook: ((row: SummonsRow) => void | Promise<void>) | undefined,
  row: SummonsRow | null,
): Promise<void> {
  if (!hook || !row) return;
  try {
    await hook(row);
  } catch {
    // The host's own trouble; the run's record is already kept.
  }
}
export type ClaimResult = { claimed: true; run: { prompt: string } } | { claimed: false };
export type RunReport = { name: string; tool: Tool; session?: string };

/** Oldest first, at most this many: Wake runs two at a time. */
const PENDING_LIMIT = 50;
/** Incidents, on top of those, so no backlog of other work hides one. */
const INCIDENTS_LIMIT = 10;
/**
 * A place's last sight moves at most this often: `pending` reads the place
 * row, so each write to it would send every open stream the list again.
 */
const SEEN_EVERY_MS = 5 * 60_000;

export async function placeOf(c: WakeContext, key: string): Promise<PlaceRow> {
  if (!KEY_SHAPE.test(key)) throw new WakeError("UNPAIRED");
  const place = await c.store.placeByKeyHash(await hashSecret(key));
  if (!place || place.forgottenAt !== undefined) throw new WakeError("UNPAIRED");
  // Revoking forgets the agent's places; this closes one a pair under way made after.
  if (await c.store.isRevoked(place.agent)) throw new WakeError("UNPAIRED");
  return place;
}

/** The place was heard from: kept at most every five minutes, and never as a write of nothing. */
async function seen(c: WakeContext, place: PlaceRow, now: number, claimed = false): Promise<void> {
  const stale = place.lastSeenAt === undefined || now - place.lastSeenAt >= SEEN_EVERY_MS;
  if (!stale && !claimed) return;
  await c.store.patchPlace(place.id, {
    ...(stale ? { lastSeenAt: now } : {}),
    ...(claimed ? { lastClaimAt: now } : {}),
  });
}

/** What the caller says of itself: a Wake that asks for incidents knows to ask its owner's consent. */
export type Asks = { incidents?: boolean };

/**
 * The place's agent's open summonses, oldest first. No text. Incidents come
 * first, and only to a Wake that asks for them: an older one would run a
 * fix as ordinary work, without its owner's consent.
 */
export async function pending(
  c: WakeContext,
  key: string,
  asks: Asks = {},
): Promise<PendingSummons[]> {
  const place = await placeOf(c, key);
  const urgent = asks.incidents
    ? await c.store.summonsesOf(place.agent, "open", INCIDENTS_LIMIT, true)
    : [];
  const rows = await c.store.summonsesOf(place.agent, "open", PENDING_LIMIT, false);
  const now = c.now();
  return [...urgent, ...rows]
    .filter((row) => !overdue(row, now))
    .map((row) => pendingOf(row, c.app));
}

/** A place whose Wake asks for incidents: `summon` makes one only while the agent has such a place. */
export async function takesIncidents(c: WakeContext, place: PlaceRow): Promise<void> {
  if (place.incidentsAt === undefined) await c.store.patchPlace(place.id, { incidentsAt: c.now() });
}

/** The first place to ask wins; every other is told it lost. */
export async function claim(
  c: WakeContext,
  key: string,
  id: string,
  asks: Asks = {},
): Promise<ClaimResult> {
  const place = await placeOf(c, key);
  const row = await c.store.summonsById(id);
  if (!row || row.agent !== place.agent) return { claimed: false };
  if (isIncident(row.kind) && !asks.incidents) return { claimed: false };
  if (row.state !== "open") return { claimed: false };
  const now = c.now();
  // Past its time, whether or not a sweep has come by: it ends here, and nobody runs it.
  const late = overdue(row, now);
  if (late) {
    await end(c, row, late, true);
    return { claimed: false };
  }
  const won = await c.store.moveSummons(id, ["open"], {
    state: "claimed",
    place: place.id,
    claimedAt: now,
    updatedAt: now,
  });
  if (!won) return { claimed: false };
  await seen(c, place, now, true);
  c.changes.publish(place.agent);
  // The prompt is read here alone: no list carries it.
  return { claimed: true, run: { prompt: (await c.store.promptOf(id)) ?? "" } };
}

/** The agent is running, under a name; a later call fills in the session. */
export async function started(
  c: WakeContext,
  key: string,
  id: string,
  run: RunReport,
): Promise<void> {
  const place = await placeOf(c, key);
  if (!isRunReport(run)) return;
  const row = await c.store.summonsById(id);
  if (!row || row.place !== place.id || row.state !== "claimed") return;
  const now = c.now();
  // Its updatedAt is the claim's lease: a later `started` keeps the run alive.
  const moved = await c.store.moveSummons(
    id,
    ["claimed"],
    {
      run: {
        name: run.name,
        tool: run.tool,
        ...(run.session === undefined ? {} : { session: run.session }),
        machine: place.machine,
        startedAt: row.run?.startedAt ?? now,
      },
      updatedAt: now,
    },
    place.id,
  );
  await seen(c, place, now);
  if (moved) c.changes.publish(place.agent);
  await tell(c.hooks?.started, moved);
}

/** What became of a run this place claimed; another place's, or a finished one, is left. */
export async function finish(
  c: WakeContext,
  key: string,
  id: string,
  outcome: "done" | "failed",
  reason?: string,
): Promise<boolean> {
  const place = await placeOf(c, key);
  const now = c.now();
  const row = await c.store.summonsById(id);
  if (!row) return false;
  const how = outcomeOf(row, outcome, reason);
  const said = how.reason === undefined ? "" : cleanReason(how.reason).trim();
  const ended = await c.store.moveSummons(
    id,
    ["claimed"],
    {
      state: how.outcome,
      finishedAt: now,
      updatedAt: now,
      ...(said ? { reason: said } : {}),
    },
    place.id,
  );
  await seen(c, place, now);
  if (ended) c.changes.publish(place.agent);
  await tell(c.hooks?.finished, ended);
  await tell(c.hooks?.ended, ended);
  return ended !== null;
}

/**
 * The run this place claimed stops on a question for its owner, or goes on.
 * Not a word of the question: it stays on the machine, and the owner's
 * devices see only that it waits (`wake:runs`).
 */
export async function waiting(
  c: WakeContext,
  key: string,
  id: string,
  waits: boolean,
): Promise<void> {
  const place = await placeOf(c, key);
  const now = c.now();
  const moved = await c.store.moveSummons(
    id,
    ["claimed"],
    { waiting: waits, updatedAt: now },
    place.id,
  );
  await seen(c, place, now);
  if (moved) c.changes.publish(place.agent);
}

/** What this place's machine saw of the fix a check it is running now is about; null where the host takes none. */
export async function prove(
  c: WakeContext,
  key: string,
  id: string,
  sent: unknown,
): Promise<ProofTaken | null> {
  if (!c.onProof && !c.onRequestProof) return null;
  const place = await placeOf(c, key);
  const row = await c.store.summonsById(id);
  const read = proofFor(row, place.id, sent);
  if (!row || "why" in read) return { taken: false, why: "why" in read ? read.why : "not_yours" };
  const { proof } = read;
  const keeping =
    proof.what === "request" ? c.onRequestProof?.(row, proof) : c.onProof?.(row, proof);
  // A kind this host doesn't take is one it doesn't know.
  if (keeping === undefined) return { taken: false, why: "shape" };
  const kept = await keeping;
  return kept === "kept" ? { taken: true } : { taken: false, why: kept };
}
