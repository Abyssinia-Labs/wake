// wake:pending, wake:claim and wake:finish, and the optional wake:started,
// wake:waiting, wake:prove and incidents' own calls (the spec's "The functions"), behind the host's own
// wrappers (client `exposeApi`), which give them their public names and the
// app's name. Each finds the place by its key's hash and answers for that
// place's agent only.
import { ConvexError, type Infer, v } from "convex/values";
import type { Doc } from "./_generated/dataModel.js";
import { type MutationCtx, mutation, type QueryCtx, query } from "./_generated/server.js";
import { deadlineOf, endingOf, LEASE_MS } from "./deadlines.js";
import { endSummons, takePrompt } from "./ends.js";
import { INCIDENT_KINDS, isIncident, outcomeOf } from "./incidents.js";
import { hashSecret, KEY_SHAPE } from "./keys.js";
import { proofFor } from "./proof.js";
import { isRevoked } from "./revoke.js";
import { target, tool } from "./schema.js";
import { cleanReason, isRunReport } from "./shape.js";
import { scheduleDue } from "./upkeep.js";
import { pictureProofFields, proofFields, requestProofFields } from "./views.js";

/** Oldest first, at most this many: Wake runs two at a time. */
const PENDING_LIMIT = 50;
/** Of each kind of incident, in a list of their own. */
const INCIDENTS_LIMIT = 10;
/**
 * A place's last sight moves at most this often. `wake:pending` reads the
 * place row, so every write to it re-runs the subscription for nothing.
 */
const SEEN_EVERY_MS = 5 * 60_000;

async function seen(
  ctx: MutationCtx,
  place: Doc<"places">,
  now: number,
  also: { lastClaimAt?: number } = {},
): Promise<void> {
  const stale = place.lastSeenAt === undefined || now - place.lastSeenAt >= SEEN_EVERY_MS;
  if (!stale && also.lastClaimAt === undefined) return;
  await ctx.db.patch(place._id, { ...(stale ? { lastSeenAt: now } : {}), ...also });
}

export async function placeOf(ctx: QueryCtx | MutationCtx, key: string): Promise<Doc<"places">> {
  if (!KEY_SHAPE.test(key)) throw new ConvexError("UNPAIRED");
  const keyHash = await hashSecret(key);
  const place = await ctx.db
    .query("places")
    .withIndex("by_key_hash", (q) => q.eq("keyHash", keyHash))
    .unique();
  if (!place || place.forgottenAt !== undefined) throw new ConvexError("UNPAIRED");
  // Revoked: one indexed read, whether or not revoking has reached this place yet.
  if (await isRevoked(ctx, place.agent)) throw new ConvexError("UNPAIRED");
  return place;
}

/** The summons `id` while this place's claim on it stands; null for any other. */
async function claimedBy(
  ctx: MutationCtx,
  place: Doc<"places">,
  id: string,
): Promise<Doc<"summonses"> | null> {
  const found = ctx.db.normalizeId("summonses", id);
  const row = found ? await ctx.db.get(found) : null;
  return row?.place === place._id && row.state === "claimed" ? row : null;
}

const listed = {
  id: v.string(),
  app: v.string(),
  kind: v.string(),
  target,
  repo: v.optional(v.string()),
  branch: v.optional(v.string()),
  at: v.number(),
};
const pendingSummons = v.object(listed);
const pendingIncident = v.object({
  ...listed,
  commit: v.string(),
  base: v.optional(v.string()),
  staging: v.optional(v.string()),
  tools: v.optional(v.array(v.string())),
});

/** wake:pending: the place's agent's open summonses, oldest first. No text. */
export const pending = query({
  args: { key: v.string(), app: v.string() },
  returns: v.array(pendingSummons),
  handler: async (ctx, args) => {
    const place = await placeOf(ctx, args.key);
    const rows = await ctx.db
      .query("summonses")
      .withIndex("by_agent_state", (q) => q.eq("agent", place.agent).eq("state", "open"))
      // Not here: a Wake from before incidents would run a fix without its owner's consent.
      .filter((q) => q.and(...INCIDENT_KINDS.map((kind) => q.neq(q.field("kind"), kind))))
      .take(PENDING_LIMIT);
    return rows.map((row) => pendingOf(row, args.app));
  },
});

function pendingOf(row: Doc<"summonses">, app: string) {
  return {
    id: row._id as string,
    app,
    kind: row.kind,
    target: row.target,
    ...(row.repo && row.branch ? { repo: row.repo, branch: row.branch } : {}),
    at: row.at,
  };
}

/**
 * wake:incidents: the place's agent's open incidents, apart from the rest,
 * so only a Wake that knows to ask its owner's consent sees one, and no
 * backlog of other work hides it.
 */
export const incidents = query({
  args: { key: v.string(), app: v.string() },
  returns: v.array(pendingIncident),
  handler: async (ctx, args) => {
    const place = await placeOf(ctx, args.key);
    const rows: Doc<"summonses">[] = [];
    for (const kind of INCIDENT_KINDS) {
      rows.push(
        ...(await ctx.db
          .query("summonses")
          .withIndex("by_agent_state_kind", (q) =>
            q.eq("agent", place.agent).eq("state", "open").eq("kind", kind),
          )
          .take(INCIDENTS_LIMIT)),
      );
    }
    return rows
      .sort((a, b) => a.at - b.at)
      .flatMap((row) =>
        row.incident && row.repo
          ? [{ ...pendingOf(row, args.app), repo: row.repo, ...row.incident }]
          : [],
      );
  },
});

/** wake:takesIncidents: this place's Wake knows them. Kept once: `summon` makes one only for an agent with such a place. */
export const takesIncidents = mutation({
  args: { key: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const place = await placeOf(ctx, args.key);
    if (place.incidentsAt === undefined) {
      await ctx.db.patch(place._id, { incidentsAt: Date.now() });
    }
    return null;
  },
});

const claimed = v.union(
  v.object({ claimed: v.literal(true), run: v.object({ prompt: v.string() }) }),
  v.object({ claimed: v.literal(false) }),
);

async function take(
  ctx: MutationCtx,
  args: { key: string; id: string },
  incident: boolean,
): Promise<Infer<typeof claimed>> {
  const place = await placeOf(ctx, args.key);
  const id = ctx.db.normalizeId("summonses", args.id);
  const row = id ? await ctx.db.get(id) : null;
  if (!row || row.agent !== place.agent || row.state !== "open") return { claimed: false };
  if (isIncident(row.kind) !== incident) return { claimed: false };
  const now = Date.now();
  // Past its time, though the job that ends it is late: it ends here, and nobody runs it.
  if ((deadlineOf(row) ?? now) < now) {
    const { state, reason } = endingOf(row);
    await endSummons(ctx, row, state, reason, now);
    return { claimed: false };
  }
  const prompt = await takePrompt(ctx, row);
  // The lease: a day without a word from the run, and it fails (upkeep.ts).
  await scheduleDue(ctx, row._id, now + LEASE_MS, {
    state: "claimed",
    place: place._id,
    claimedAt: now,
    updatedAt: now,
  });
  await seen(ctx, place, now, { lastClaimAt: now });
  return { claimed: true, run: { prompt } };
}

/** wake:claim: the first place to ask wins; every other is told it lost. Never an incident. */
export const claim = mutation({
  args: { key: v.string(), id: v.string() },
  returns: claimed,
  handler: async (ctx, args) => await take(ctx, args, false),
});

/** wake:claimIncident: the same for an incident, and nothing else. */
export const claimIncident = mutation({
  args: { key: v.string(), id: v.string() },
  returns: claimed,
  handler: async (ctx, args) => await take(ctx, args, true),
});

/**
 * wake:started: the agent is running, under a name people see and the
 * session its owner resumes. A later call for the same run replaces the
 * first (the session id of Codex and Cursor comes after they start).
 */
export const started = mutation({
  args: {
    key: v.string(),
    id: v.string(),
    run: v.object({ name: v.string(), tool, session: v.optional(v.string()) }),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const place = await placeOf(ctx, args.key);
    const row = await claimedBy(ctx, place, args.id);
    if (!row || !isRunReport(args.run)) return null;
    const now = Date.now();
    await ctx.db.patch(row._id, {
      run: {
        name: args.run.name,
        tool: args.run.tool,
        ...(args.run.session === undefined ? {} : { session: args.run.session }),
        machine: place.machine,
        startedAt: row.run?.startedAt ?? now,
      },
      updatedAt: now,
    });
    await seen(ctx, place, now);
    return null;
  },
});

/**
 * wake:finish: what became of a run this place claimed. True when it ended
 * one; false, never a throw, for another place's summons, one already
 * ended, or an id that is no summons. (`exposeApi`'s `finish` answers null,
 * as the spec has it.) A key that opens nothing still throws UNPAIRED.
 */
export const finish = mutation({
  args: {
    key: v.string(),
    id: v.string(),
    outcome: v.union(v.literal("done"), v.literal("failed")),
    reason: v.optional(v.string()),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const place = await placeOf(ctx, args.key);
    // Another place's run, or one already finished: nothing of this place's to end.
    const row = await claimedBy(ctx, place, args.id);
    if (!row) return false;
    const now = Date.now();
    // A check is done only with an answer for its commit (incidents.ts).
    const how = outcomeOf(row, args.outcome, args.reason);
    // People read the reason in the host, so control characters go.
    const reason = how.reason === undefined ? undefined : cleanReason(how.reason);
    await endSummons(ctx, row, how.outcome, reason, now);
    await seen(ctx, place, now);
    return true;
  },
});

/**
 * wake:waiting: the run this place claimed stops on a question for its
 * owner, or goes on. Not a word of the question: it stays on the machine,
 * and the owner's devices see only that it waits (`wake:runs`).
 */
export const waiting = mutation({
  args: { key: v.string(), id: v.string(), waiting: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const place = await placeOf(ctx, args.key);
    const row = await claimedBy(ctx, place, args.id);
    if (!row) return null;
    const now = Date.now();
    const patch = { waiting: args.waiting, updatedAt: now };
    // Done waiting, its lease is a day again: sooner than the week's wake-up.
    if (row.waiting && !args.waiting) await scheduleDue(ctx, row._id, now + LEASE_MS, patch);
    else await ctx.db.patch(row._id, patch);
    await seen(ctx, place, now);
    return null;
  },
});

/**
 * wake:prove, up to the host's own part: whether what this place saw of a
 * check's test goes with a check it is running now. It only reads: the host
 * keeps the proof (client `exposeProve`), in the same transaction.
 */
export const provable = query({
  // Any value, so that one the spec refuses gets its answer and not an error.
  args: { key: v.string(), id: v.string(), proof: v.any() },
  returns: v.union(
    v.object({
      id: v.string(),
      subject: v.string(),
      agent: v.string(),
      proof: v.union(
        v.object(proofFields),
        v.object(requestProofFields),
        v.object(pictureProofFields),
      ),
    }),
    v.object({
      why: v.union(
        v.literal("not_yours"),
        v.literal("over"),
        v.literal("commit"),
        v.literal("shape"),
      ),
    }),
  ),
  handler: async (ctx, args) => {
    const place = await placeOf(ctx, args.key);
    const found = ctx.db.normalizeId("summonses", args.id);
    const row = found ? await ctx.db.get(found) : null;
    const read = proofFor(row, place._id, args.proof);
    if (!row || "why" in read) return "why" in read ? read : { why: "not_yours" as const };
    return { id: row._id, subject: row.subject, agent: row.agent, proof: read.proof };
  },
});
