// The record of the one-time `migrate` (migrate.ts), as others read it: how
// far it is, and whom an old summons's end is told to.
import type { Doc } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";

export const NAME = "0.5.0";

export async function migrationOf(ctx: QueryCtx): Promise<Doc<"migrations"> | null> {
  return await ctx.db
    .query("migrations")
    .withIndex("by_name", (q) => q.eq("name", NAME))
    .unique();
}

/**
 * The host's mutation for the end of `row`: its own, or `migrate`'s for one
 * made before the migration began. Read as it ends and never copied to the
 * row, so it holds whatever happens to an old summons before its page is
 * reached, and a handle given later counts. One made since without a
 * mutation is told to nobody, as its app chose.
 */
export async function toldOf(ctx: QueryCtx, row: Doc<"summonses">): Promise<string | undefined> {
  if (row.onEnded !== undefined) return row.onEnded;
  const migration = await migrationOf(ctx);
  return migration && row._creationTime < migration.cutoff ? migration.onEnded : undefined;
}
