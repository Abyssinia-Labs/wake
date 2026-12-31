// What the host does with summonses (the spec's "A summons's life"): make
// one when a person asks, let the owner answer one someone else made, and
// settle the waiting ones that stop being wanted. The host decides what
// asks (an assignment, a mention); the component keeps the rules.
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api.js";
import type { Doc, Id } from "./_generated/dataModel.js";
import {
  internalMutation,
  type MutationCtx,
  mutation,
  type QueryCtx,
  query,
} from "./_generated/server.js";
import { ASK_MS, deadlineOf, INCIDENT_OPEN_MS, OPEN_MS, PLACE_FORGOTTEN } from "./deadlines.js";
import { endSummons, lapse } from "./ends.js";
import { hasIncident, incidentInfo, isIncident } from "./incidents.js";
import { isRevoked } from "./revoke.js";
import { target } from "./schema.js";
import { checkSummons } from "./shape.js";
import { scheduleDue } from "./upkeep.js";
import { summonsView, viewOf } from "./views.js";

/** The spec's "nothing has claimed it in thirty minutes". */
export const UNCLAIMED_MS = 30 * 60_000;
const LIVE = ["asking", "open", "claimed"] as const;

/** Live summonses read about one subject at most, per state: one per agent is the rule. */
const LIVE_SCAN = 200;
/** Ended ones `forSubject` reads, newest first, to show each agent's last. */
const RECENT_SCAN = 200;

/** The live summonses about `subject`, one indexed read per live state, so ended ones never crowd them out. */
async function liveFor(
  ctx: QueryCtx,
  subject: string,
  agent?: string,
): Promise<Doc<"summonses">[]> {
  const out: Doc<"summonses">[] = [];
  for (const state of LIVE) {
    const rows =
      agent === undefined
        ? await ctx.db
            .query("summonses")
            .withIndex("by_subject_state", (q) => q.eq("subject", subject).eq("state", state))
            .take(LIVE_SCAN)
        : await ctx.db
            .query("summonses")
            .withIndex("by_subject_agent", (q) =>
              q.eq("subject", subject).eq("agent", agent).eq("state", state),
            )
            .take(LIVE_SCAN);
    out.push(...rows);
  }
  return out;
}

async function open(ctx: MutationCtx, id: Id<"summonses">, now: number): Promise<void> {
  await ctx.db.patch(id, { state: "open", updatedAt: now });
  await ctx.scheduler.runAfter(UNCLAIMED_MS, internal.summonses.noticeUnclaimed, { id });
}

/** Whether one of the agent's machines runs a Wake that takes incidents. */
async function takesIncidents(ctx: QueryCtx, agent: string): Promise<boolean> {
  const places = await ctx.db
    .query("places")
    .withIndex("by_agent_forgotten", (q) => q.eq("agent", agent).eq("forgottenAt", undefined))
    .take(100);
  return places.some((place) => place.incidentsAt !== undefined);
}

/**
 * A person asked `agent` about `subject`. The owner asking opens it; anyone
 * else's ask waits for the owner (`answer`), and `askerName` is how the
 * owner's devices say who asks. A live one for the same agent and subject
 * is joined, not doubled. Only call it for a person's action: an agent's
 * own write never summons.
 */
export const summon = mutation({
  args: {
    agent: v.string(),
    owner: v.string(),
    askedBy: v.string(),
    askerName: v.optional(v.string()),
    scope: v.optional(v.string()),
    subject: v.string(),
    kind: v.string(),
    target,
    repo: v.optional(v.string()),
    branch: v.optional(v.string()),
    commit: v.optional(v.string()),
    base: v.optional(v.string()),
    staging: v.optional(v.string()),
    tools: v.optional(v.array(v.string())),
    prompt: v.string(),
    /** The host's `onEnded` mutation as a function handle (the client's `onEnded` option). */
    onEnded: v.optional(v.string()),
  },
  returns: v.string(),
  handler: async (ctx, args) => {
    checkSummons(args);
    // Revoked for good: nothing it is asked runs, so nothing is made to wait.
    if (await isRevoked(ctx, args.agent)) throw new ConvexError("AGENT_UNAVAILABLE");
    const urgent = isIncident(args.kind);
    if (urgent) {
      // Its owner consented beforehand, so it never waits for a yes, and nobody else can ask for one.
      if (args.askedBy !== args.owner) {
        throw new ConvexError("INVALID_SUMMONS: askedBy is the owner");
      }
      if (!(await takesIncidents(ctx, args.agent))) throw new ConvexError("NO_INCIDENT_PLACE");
    }
    const now = Date.now();
    let [live] = await liveFor(ctx, args.subject, args.agent);
    const deadline = live ? deadlineOf(live) : null;
    if (live && deadline !== null && deadline <= now) {
      // Past its wait (a claim made before leases, or one whose job is
      // late): it ends now, so it can't block this ask.
      await lapse(ctx, live, now);
      live = undefined;
    }
    if (live?.place && (await ctx.db.get(live.place))?.forgottenAt !== undefined) {
      // Its machine was just forgotten, and this run is about to end for it.
      await endSummons(ctx, live, "failed", PLACE_FORGOTTEN, now);
      live = undefined;
    }
    if (live) {
      // Joined: nothing changes, so nothing is written (a write re-runs
      // every `wake:pending` that reads the row), unless it is the owner's
      // yes a waiting one needed.
      if (live.state === "asking" && args.askedBy === live.owner) await open(ctx, live._id, now);
      // A summons made before the host gave `onEnded` takes it now, once.
      if (args.onEnded !== undefined && live.onEnded !== args.onEnded) {
        await ctx.db.patch(live._id, { onEnded: args.onEnded });
      }
      return live._id;
    }
    const { prompt, commit: _c, base: _b, staging: _s, tools: _t, ...row } = args;
    const incident = incidentInfo(args);
    const id = await ctx.db.insert("summonses", {
      ...row,
      ...(incident ? { incident } : {}),
      state: "asking",
      at: now,
      updatedAt: now,
    });
    await ctx.db.insert("prompts", {
      summons: id,
      text: prompt,
      ...(args.scope === undefined ? {} : { scope: args.scope }),
    });
    if (args.askedBy === args.owner) await open(ctx, id, now);
    // One wake-up when its wait would end: an ask's week, or an open one's.
    await scheduleDue(ctx, id, now + (urgent ? INCIDENT_OPEN_MS : Math.min(ASK_MS, OPEN_MS)));
    return id;
  },
});

/**
 * The owner's yes opens an ask, where places see it; their no drops it.
 * From the host (`answer`) or from one of the owner's devices (`wake:answer`).
 */
export async function answerAsk(
  ctx: MutationCtx,
  row: Doc<"summonses">,
  yes: boolean,
): Promise<void> {
  if (row.state !== "asking") return;
  const now = Date.now();
  if (yes) await open(ctx, row._id, now);
  else await endSummons(ctx, row, "dropped", "The owner said no.", now);
}

/** The owner's answer to a summons someone else made. The host checks it is the owner. */
export const answer = mutation({
  args: { id: v.string(), yes: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("summonses", args.id);
    const row = id ? await ctx.db.get(id) : null;
    if (row) await answerAsk(ctx, row, args.yes);
    return null;
  },
});

/**
 * Ends what still waits about `subject`, for one agent or every agent (and
 * one kind or every kind): unassigned, closed, answered from a live
 * session. A claimed one is its run's to end. Answers how many it ended.
 */
export const settle = mutation({
  args: {
    subject: v.string(),
    agent: v.optional(v.string()),
    kind: v.optional(v.string()),
    state: v.union(v.literal("done"), v.literal("dropped")),
    reason: v.string(),
  },
  returns: v.number(),
  handler: async (ctx, args) => {
    const now = Date.now();
    let ended = 0;
    for (const row of await liveFor(ctx, args.subject, args.agent)) {
      if (row.state === "claimed" || (args.kind !== undefined && row.kind !== args.kind)) continue;
      // Only its own run answers a check, so the host ends one without an answer.
      const isCheck = hasIncident(row) && row.kind === "incident-check";
      const state = isCheck ? "dropped" : args.state;
      await endSummons(ctx, row, state, args.reason, now);
      ended += 1;
    }
    return ended;
  },
});

/** Each agent's latest summons about `subject`, for the host to show where it was made. */
export const forSubject = query({
  args: { subject: v.string() },
  returns: v.array(summonsView),
  handler: async (ctx, args) => {
    // An agent's live one always shows; otherwise its newest, read newest
    // first so a tie on `updatedAt` goes to the one made later.
    const latest = new Map<string, Doc<"summonses">>();
    for (const row of await liveFor(ctx, args.subject)) latest.set(row.agent, row);
    const recent = await ctx.db
      .query("summonses")
      .withIndex("by_subject_updated", (q) => q.eq("subject", args.subject))
      .order("desc")
      .take(RECENT_SCAN);
    for (const row of recent) if (!latest.has(row.agent)) latest.set(row.agent, row);
    return [...latest.values()].map(viewOf);
  },
});

/** Half an hour after it opened: if nothing has claimed it, it says so (`unclaimed`). */
export const noticeUnclaimed = internalMutation({
  args: { id: v.id("summonses") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.id);
    if (row?.state === "open" && row.noticedAt === undefined) {
      await ctx.db.patch(row._id, { noticedAt: Date.now() });
    }
    return null;
  },
});
