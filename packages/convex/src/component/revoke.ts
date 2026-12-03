// A revoked agent (the spec's "Pairing" and "The functions"): kept as a
// row, so every key and code of its is refused by one indexed read however
// many rows it has, and what it leaves behind is cleaned up in batches
// through the scheduler, never in one unbounded transaction.
import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import type { MutationCtx, QueryCtx } from "./_generated/server.js";
import { internalMutation } from "./_generated/server.js";
import { endSummons } from "./ends.js";
import { forgetRow } from "./upkeep.js";

/** Rows of each kind one batch changes at most. */
const BATCH = 100;
export const REVOKED = "The agent was revoked.";

export async function isRevoked(ctx: QueryCtx | MutationCtx, agent: string): Promise<boolean> {
  const row = await ctx.db
    .query("revoked")
    .withIndex("by_agent", (q) => q.eq("agent", agent))
    .first();
  return row !== null;
}

/**
 * One batch of a revoked agent's leftovers: live places and devices are
 * forgotten, live codes spent, waiting summonses dropped and running ones
 * failed. Each read is a range of rows that still need the change, so a
 * changed row leaves it. True while a batch came back full.
 */
async function retireBatch(ctx: MutationCtx, agent: string, now: number): Promise<boolean> {
  let more = false;
  for (const table of ["places", "devices"] as const) {
    const rows = await ctx.db
      .query(table)
      .withIndex("by_agent_forgotten", (q) => q.eq("agent", agent).eq("forgottenAt", undefined))
      .take(BATCH);
    for (const row of rows) await forgetRow(ctx, table, row, now, REVOKED);
    more ||= rows.length === BATCH;
  }
  for (const table of ["codes", "watchCodes"] as const) {
    const rows = await ctx.db
      .query(table)
      .withIndex("by_agent_live", (q) => q.eq("agent", agent).eq("usedAt", undefined))
      .take(BATCH);
    for (const row of rows) await ctx.db.patch(row._id, { usedAt: now });
    more ||= rows.length === BATCH;
  }
  for (const state of ["asking", "open", "claimed"] as const) {
    const rows = await ctx.db
      .query("summonses")
      .withIndex("by_agent_state", (q) => q.eq("agent", agent).eq("state", state))
      .take(BATCH);
    for (const row of rows) {
      await endSummons(ctx, row, state === "claimed" ? "failed" : "dropped", REVOKED, now);
    }
    more ||= rows.length === BATCH;
  }
  return more;
}

/** Revokes `agent` for good, and cleans up a first batch now and the rest through the scheduler. */
export async function revoke(ctx: MutationCtx, agent: string): Promise<void> {
  const now = Date.now();
  if (!(await isRevoked(ctx, agent))) await ctx.db.insert("revoked", { agent, at: now });
  if (await retireBatch(ctx, agent, now)) {
    await ctx.scheduler.runAfter(0, internal.revoke.retire, { agent });
  }
}

export const retire = internalMutation({
  args: { agent: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (await retireBatch(ctx, args.agent, Date.now())) {
      await ctx.scheduler.runAfter(0, internal.revoke.retire, args);
    }
    return null;
  },
});
