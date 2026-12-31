// Deleting a host's tenant (a workspace, an account): everything the
// component keeps for that scope, in batches small enough for one
// mutation. The host calls it until it answers `done`, from its own
// deletion steps.
import { v } from "convex/values";
import { mutation } from "./_generated/server.js";

/**
 * Rows one call deletes at most. A prompt is up to 196 KB and is read twice
 * on its way out, so 25 of the largest are 10 MB of the 16 MiB Convex reads.
 */
const BATCH = 25;
const TABLES = ["prompts", "summonses", "codes", "places", "watchCodes", "devices"] as const;

export const deleteScope = mutation({
  args: { scope: v.string() },
  returns: v.object({ deleted: v.number(), done: v.boolean() }),
  handler: async (ctx, args) => {
    let deleted = 0;
    for (const table of TABLES) {
      const rows = await ctx.db
        .query(table)
        .withIndex("by_scope", (q) => q.eq("scope", args.scope))
        .take(BATCH - deleted);
      for (const row of rows) await ctx.db.delete(row._id);
      deleted += rows.length;
      if (deleted >= BATCH) return { deleted, done: false };
    }
    return { deleted, done: true };
  },
});
