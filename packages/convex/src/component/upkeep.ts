// What ends summonses nobody else will, and deletes what is done with,
// each through the scheduler for one row at the moment it is due: no
// sweep scans a table, so the cost follows what happens, not what is kept.
// deadlines.ts has the numbers.
import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import type { Doc } from "./_generated/dataModel.js";
import { internalMutation, type MutationCtx } from "./_generated/server.js";
import { deadlineOf, endingOf, FORGOTTEN_KEEP_MS, PLACE_FORGOTTEN } from "./deadlines.js";
import { endSummons } from "./ends.js";

/** Runs a place could have at once, and more: Wake runs two at a time. */
const RUNS_PER_PLACE = 100;

const kept = v.union(
  v.literal("codes"),
  v.literal("watchCodes"),
  v.literal("places"),
  v.literal("devices"),
  v.literal("summonses"),
);
type Kept = "codes" | "watchCodes" | "places" | "devices" | "summonses";

/**
 * The longest one wake-up waits. A JavaScript timer takes at most 2^31 ms
 * (24.8 days) and fires at once past it, as convex-test's do, so a deletion
 * months off is reached in hops: one point read each, four for 90 days.
 */
const LONGEST_HOP_MS = 20 * 24 * 3_600_000;

/** Deletes a row of `table` at `at`, if it is still done with then. */
export async function dropAt(ctx: MutationCtx, table: Kept, id: string, at: number): Promise<void> {
  const hop = Math.min(at, Date.now() + LONGEST_HOP_MS);
  await ctx.scheduler.runAt(hop, internal.upkeep.drop, { table, id, at });
}

/** A place or device stops working, and is deleted a month on. A place's runs fail. */
export async function forgetRow(
  ctx: MutationCtx,
  table: "places" | "devices",
  row: Doc<"places"> | Doc<"devices">,
  now: number,
  reason = PLACE_FORGOTTEN,
): Promise<void> {
  await ctx.db.patch(row._id, { forgottenAt: now });
  await dropAt(ctx, table, row._id, now + FORGOTTEN_KEEP_MS);
  if (table !== "places") return;
  const place = ctx.db.normalizeId("places", row._id);
  if (!place) return;
  const running = await ctx.db
    .query("summonses")
    .withIndex("by_place_state", (q) => q.eq("place", place).eq("state", "claimed"))
    .take(RUNS_PER_PLACE);
  for (const one of running) await endSummons(ctx, one, "failed", reason, now);
}

/**
 * A live summons's wait may have ended: past its deadline it ends with a
 * reason; before it (a word from its run moved it on), it wakes again then.
 */
export const due = internalMutation({
  args: { id: v.id("summonses") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.id);
    const at = row ? deadlineOf(row) : null;
    if (!row || at === null) return null;
    const now = Date.now();
    if (at > now) {
      await ctx.scheduler.runAt(at, internal.upkeep.due, args);
      return null;
    }
    const { state, reason } = endingOf(row);
    await endSummons(ctx, row, state, reason, now);
    return null;
  },
});

/** Deletes a row that is still done with: a code, a forgotten place or device, an ended summons. */
export const drop = internalMutation({
  args: { table: kept, id: v.string(), at: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { table } = args;
    if (args.at !== undefined && args.at > Date.now()) {
      await dropAt(ctx, table, args.id, args.at);
      return null;
    }
    if (table === "summonses") {
      const id = ctx.db.normalizeId(table, args.id);
      const row = id ? await ctx.db.get(id) : null;
      if (row && deadlineOf(row) === null) await ctx.db.delete(row._id);
    } else if (table === "places" || table === "devices") {
      const id = ctx.db.normalizeId(table, args.id);
      const row = id ? await ctx.db.get(id) : null;
      if (row && row.forgottenAt !== undefined) await ctx.db.delete(row._id);
    } else {
      const id = ctx.db.normalizeId(table, args.id);
      if (id && (await ctx.db.get(id))) await ctx.db.delete(id);
    }
    return null;
  },
});
