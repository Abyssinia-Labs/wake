// A revoked agent (the spec's "Pairing" and "The functions"): kept as a
// row, so every key and code of its is refused by one indexed read however
// many rows it has, and what it leaves behind is cleaned up after that,
// in steps through the scheduler, never in one unbounded transaction.
import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import type { MutationCtx, QueryCtx } from "./_generated/server.js";
import { internalMutation } from "./_generated/server.js";
import { endSummons } from "./ends.js";
import { closeRow, ENDS_PER_STEP } from "./upkeep.js";

/** Places, devices and codes of each kind one transaction changes at most. They are small. */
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
 * Its live places and devices are forgotten and its live codes spent, a
 * batch at a time. Its keys are refused without this (`isRevoked`): it is
 * for the host's lists. True while a batch came back full.
 */
async function closeBatch(ctx: MutationCtx, agent: string, now: number): Promise<boolean> {
  let more = false;
  for (const table of ["places", "devices"] as const) {
    const rows = await ctx.db
      .query(table)
      .withIndex("by_agent_forgotten", (q) => q.eq("agent", agent).eq("forgottenAt", undefined))
      .take(BATCH);
    for (const row of rows) await closeRow(ctx, table, row, now);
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
  return more;
}

/**
 * Ends some of its live summonses: waiting ones are dropped, running ones
 * failed. Each read is a range of live rows, so an ended one leaves it.
 * True while there may be more.
 */
async function endBatch(ctx: MutationCtx, agent: string, now: number): Promise<boolean> {
  let left = ENDS_PER_STEP;
  for (const state of ["asking", "open", "claimed"] as const) {
    const rows = await ctx.db
      .query("summonses")
      .withIndex("by_agent_state", (q) => q.eq("agent", agent).eq("state", state))
      .take(left);
    for (const row of rows) {
      await endSummons(ctx, row, state === "claimed" ? "failed" : "dropped", REVOKED, now);
    }
    left -= rows.length;
    if (left === 0) return true;
  }
  return false;
}

/**
 * Revokes `agent` for good. From this transaction on nothing of its works.
 * It reads none of its summonses, so nothing they hold can undo it: they
 * end right after, through the scheduler.
 */
export async function revoke(ctx: MutationCtx, agent: string): Promise<void> {
  const now = Date.now();
  if (!(await isRevoked(ctx, agent))) await ctx.db.insert("revoked", { agent, at: now });
  const close = await closeBatch(ctx, agent, now);
  await ctx.scheduler.runAfter(0, internal.revoke.retire, { agent, close });
}

/**
 * One step of what follows, then the next, until nothing of the agent's is
 * left live. `close`: there are more places, devices or codes. Else they are
 * left alone, so a code made since still answers `agent_unavailable`.
 */
export const retire = internalMutation({
  args: { agent: v.string(), close: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, { agent, close = true }) => {
    const now = Date.now();
    const more = { close: close && (await closeBatch(ctx, agent, now)) };
    if ((await endBatch(ctx, agent, now)) || more.close) {
      await ctx.scheduler.runAfter(0, internal.revoke.retire, { agent, ...more });
    }
    return null;
  },
});
