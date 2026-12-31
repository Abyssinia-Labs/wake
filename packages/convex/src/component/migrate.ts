// Brings rows made before 0.5.0 under its upkeep, once, after upgrading:
// a summons's prompt moves off its row, and every row that would have had a
// deadline or a deletion scheduled when it was made gets one now. Rows
// already past theirs go at once: summonses ended over 90 days ago, places
// and devices forgotten over 30, expired codes.
//
// Cost-safe to call again: `run` starts it only once (the `migrations`
// row), it stops at rows made after it started (`cutoff`), which have
// their own jobs, and a summons with a job (`dueAt`) is left alone. In
// pages of 100 through the scheduler, table by table.
import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import type { Doc } from "./_generated/dataModel.js";
import {
  internalMutation,
  type MutationCtx,
  mutation,
  type QueryCtx,
  query,
} from "./_generated/server.js";
import { CODE_KEEP_MS, deadlineOf, ENDED_KEEP_MS, FORGOTTEN_KEEP_MS } from "./deadlines.js";
import { dropAt, scheduleDue } from "./upkeep.js";

const NAME = "0.5.0";
const PAGE = 100;
const TABLES = ["summonses", "codes", "watchCodes", "places", "devices"] as const;
type Page = { isDone: boolean; continueCursor: string };

async function summons(
  ctx: MutationCtx,
  row: Doc<"summonses">,
  now: number,
  onEnded: string | undefined,
): Promise<void> {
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
  if (row.dueAt !== undefined) return;
  const deadline = deadlineOf(row);
  if (deadline !== null) {
    // From here it ends on its own, so the host hears of it as of a new one.
    const told = onEnded === undefined || row.onEnded !== undefined ? {} : { onEnded };
    await scheduleDue(ctx, row._id, Math.max(deadline, now), told);
    return;
  }
  const at = Math.max(row.updatedAt + ENDED_KEEP_MS, now);
  await ctx.db.patch(row._id, { dueAt: at });
  await dropAt(ctx, "summonses", row._id, at);
}

/** One page of `table`, rows made before `cutoff` only; done at the first made after. */
async function page(
  ctx: MutationCtx,
  table: (typeof TABLES)[number],
  cursor: string | null,
  { cutoff, onEnded }: Pick<Doc<"migrations">, "cutoff" | "onEnded">,
  now: number,
): Promise<Page> {
  const opts = { numItems: PAGE, cursor };
  const before = <R extends { _creationTime: number }>(rows: R[]) =>
    rows.filter((row) => row._creationTime < cutoff);
  const past = (rows: { _creationTime: number }[]) =>
    rows.some((row) => row._creationTime >= cutoff);
  if (table === "summonses") {
    const found = await ctx.db.query(table).paginate(opts);
    for (const row of before(found.page)) await summons(ctx, row, now, onEnded);
    return { ...found, isDone: found.isDone || past(found.page) };
  }
  if (table === "codes" || table === "watchCodes") {
    const found = await ctx.db.query(table).paginate(opts);
    for (const row of before(found.page)) {
      await dropAt(ctx, table, row._id, Math.max(row.expiresAt + CODE_KEEP_MS, now));
    }
    return { ...found, isDone: found.isDone || past(found.page) };
  }
  const found = await ctx.db.query(table).paginate(opts);
  for (const row of before(found.page)) {
    if (row.forgottenAt === undefined) continue;
    await dropAt(ctx, table, row._id, Math.max(row.forgottenAt + FORGOTTEN_KEEP_MS, now));
  }
  return { ...found, isDone: found.isDone || past(found.page) };
}

/** One page of one table; schedules the next page, or the next table, or marks it done. */
type Progress = { table: number; cursor: string | null; cutoff: number };

/** Schedules the step at `at`, and keeps it on the run's row: where to resume, and its job. */
async function next(ctx: MutationCtx, run: Doc<"migrations">, at: Progress): Promise<void> {
  const job = await ctx.scheduler.runAfter(0, internal.migrate.step, at);
  await ctx.db.patch(run._id, { table: at.table, cursor: at.cursor, job });
}

async function runOf(ctx: QueryCtx): Promise<Doc<"migrations"> | null> {
  return await ctx.db
    .query("migrations")
    .withIndex("by_name", (q) => q.eq("name", NAME))
    .unique();
}

/**
 * One page of one table; schedules the next page, or the next table, or
 * marks it done. A step that throws changes nothing, its page included,
 * so `run` resumes at that same page.
 */
export const step = internalMutation({
  args: { table: v.number(), cursor: v.union(v.string(), v.null()), cutoff: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await runOf(ctx);
    if (!run || run.doneAt !== undefined) return null;
    const table = TABLES[args.table];
    if (!table) {
      await ctx.db.patch(run._id, { doneAt: Date.now() });
      return null;
    }
    const done = await page(ctx, table, args.cursor, run, Date.now());
    await next(
      ctx,
      run,
      done.isDone
        ? { table: args.table + 1, cursor: null, cutoff: args.cutoff }
        : { table: args.table, cursor: done.continueCursor, cutoff: args.cutoff },
    );
    return null;
  },
});

/**
 * Starts bringing the rows of a release before 0.5.0 under upkeep; it
 * finishes on its own through the scheduler. True when it started, or
 * resumed one whose step died (where it was, with the same cutoff); false
 * while one runs and once it is done.
 */
export const run = mutation({
  args: { onEnded: v.optional(v.string()) },
  returns: v.boolean(),
  handler: async (ctx, { onEnded }) => {
    const ran = await runOf(ctx);
    if (!ran) {
      // Through this millisecond: `_creationTime` has fractions of one.
      const cutoff = Date.now() + 1;
      const id = await ctx.db.insert("migrations", {
        name: NAME,
        cutoff,
        ...(onEnded === undefined ? {} : { onEnded }),
      });
      const run = await ctx.db.get(id);
      if (run) await next(ctx, run, { table: 0, cursor: null, cutoff });
      return true;
    }
    if (ran.doneAt !== undefined) return false;
    const job = ran.job ? await ctx.db.system.get(ran.job) : null;
    const kind = job?.state.kind;
    if (kind === "pending" || kind === "inProgress") return false;
    await next(ctx, ran, { table: ran.table ?? 0, cursor: ran.cursor ?? null, cutoff: ran.cutoff });
    return true;
  },
});

/** Whether it went through every old row. Before `run`, and while it works, false. */
export const isDone = query({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => (await runOf(ctx))?.doneAt !== undefined,
});
