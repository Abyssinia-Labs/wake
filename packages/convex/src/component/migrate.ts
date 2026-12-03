// Brings rows made before 0.5.0 under its upkeep, once, after upgrading:
// a summons's prompt moves off its row, and every row that would have had a
// deadline or a deletion scheduled when it was made gets one now. In pages
// of 100 through the scheduler, table by table, so no transaction reads
// more than a page. Safe to run twice: each job checks its row first.
import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import type { Doc } from "./_generated/dataModel.js";
import { internalMutation, type MutationCtx, mutation } from "./_generated/server.js";
import { CODE_KEEP_MS, deadlineOf, ENDED_KEEP_MS, FORGOTTEN_KEEP_MS } from "./deadlines.js";
import { dropAt } from "./upkeep.js";

const PAGE = 100;
const TABLES = ["summonses", "codes", "watchCodes", "places", "devices"] as const;
type Page = { isDone: boolean; continueCursor: string };

async function summons(ctx: MutationCtx, row: Doc<"summonses">, now: number): Promise<void> {
  if (row.prompt !== undefined) {
    // A claimed or ended one needs its prompt no more; a waiting one keeps it, off the row.
    if (row.state === "asking" || row.state === "open") {
      await ctx.db.insert("prompts", {
        summons: row._id,
        text: row.prompt,
        ...(row.scope === undefined ? {} : { scope: row.scope }),
      });
    }
    await ctx.db.patch(row._id, { prompt: undefined });
  }
  const deadline = deadlineOf(row);
  if (deadline !== null) {
    await ctx.scheduler.runAt(Math.max(deadline, now), internal.upkeep.due, { id: row._id });
  } else {
    await dropAt(ctx, "summonses", row._id, Math.max(row.updatedAt + ENDED_KEEP_MS, now));
  }
}

/** One page of `TABLES[table]`, each row given what it would have had. */
async function page(
  ctx: MutationCtx,
  table: (typeof TABLES)[number],
  cursor: string | null,
  now: number,
): Promise<Page> {
  const opts = { numItems: PAGE, cursor };
  if (table === "summonses") {
    const found = await ctx.db.query(table).paginate(opts);
    for (const row of found.page) await summons(ctx, row, now);
    return found;
  }
  if (table === "codes" || table === "watchCodes") {
    const found = await ctx.db.query(table).paginate(opts);
    for (const row of found.page) {
      await dropAt(ctx, table, row._id, Math.max(row.expiresAt + CODE_KEEP_MS, now));
    }
    return found;
  }
  const found = await ctx.db.query(table).paginate(opts);
  for (const row of found.page) {
    if (row.forgottenAt === undefined) continue;
    await dropAt(ctx, table, row._id, Math.max(row.forgottenAt + FORGOTTEN_KEEP_MS, now));
  }
  return found;
}

/** One page of one table; schedules the next page, or the next table. */
export const step = internalMutation({
  args: { table: v.number(), cursor: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const table = TABLES[args.table];
    if (!table) return null;
    const done = await page(ctx, table, args.cursor, Date.now());
    const next = done.isDone
      ? { table: args.table + 1, cursor: null }
      : { table: args.table, cursor: done.continueCursor };
    if (next.table < TABLES.length) await ctx.scheduler.runAfter(0, internal.migrate.step, next);
    return null;
  },
});

/**
 * Starts bringing the rows of a release before 0.5.0 under upkeep; it
 * finishes on its own through the scheduler. Call it once after upgrading
 * (the client's `migrate`).
 */
export const run = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    await ctx.scheduler.runAfter(0, internal.migrate.step, { table: 0, cursor: null });
    return null;
  },
});
