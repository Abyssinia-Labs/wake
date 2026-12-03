// Rate limits on the routes anyone on the internet can reach: pair, watch
// and forget, counted per caller's address where the host trusts one
// (`clientIp`): tries each minute, and wrong tries each hour, after which
// that address is locked out until the hour is out. Nothing counts every
// caller together: a limit for all is one an attacker fills to shut pairing
// for everyone, so the backstop on cost is the host's edge rate limit.
// Addresses arrive hashed (the route hashes them).
//
// A small table here rather than `@convex-dev/rate-limiter`: a nested
// component is one every host would have to install and configure, and
// two counters an address need no more than this. Closed windows are
// deleted by one job, `sweep`, a batch at a time by window start: never a
// job per row.
import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import type { Doc } from "./_generated/dataModel.js";
import type { MutationCtx } from "./_generated/server.js";
import { internalMutation } from "./_generated/server.js";
import { HOUR, type Limit, type LimitRoute, MINUTE, type RateLimited } from "./guards.js";

export { limitArgs, rateLimited } from "./guards.js";

/** Windows one sweep deletes at most. */
const SWEEP_BATCH = 200;
const SWEEPER = "limits";

function bucketsOf(route: LimitRoute, ipHash: string) {
  return { tries: `${route}:ip:${ipHash}:m`, wrong: `${route}:fail:ip:${ipHash}:h` };
}

async function countOf(ctx: MutationCtx, bucket: string, windowStart: number) {
  return await ctx.db
    .query("limits")
    .withIndex("by_bucket", (q) => q.eq("bucket", bucket).eq("windowStart", windowStart))
    .unique();
}

/** Schedules the sweep for `at`, and keeps its job on the `jobs` row. */
async function schedule(ctx: MutationCtx, row: Doc<"jobs"> | null, at: number): Promise<void> {
  const job = await ctx.scheduler.runAt(at, internal.limits.sweep, {});
  if (row) await ctx.db.patch(row._id, { at, job });
  else await ctx.db.insert("jobs", { name: SWEEPER, at, job });
}

/**
 * The one sweep, scheduled for `at` unless one already waits. A job that
 * died (failed, canceled, gone) waits for nothing, so it is replaced.
 */
async function sweepBy(ctx: MutationCtx, at: number): Promise<void> {
  const row = await ctx.db
    .query("jobs")
    .withIndex("by_name", (q) => q.eq("name", SWEEPER))
    .unique();
  const job = row?.job ? await ctx.db.system.get(row.job) : null;
  const kind = job?.state.kind;
  if (kind === "pending" || kind === "inProgress") return;
  await schedule(ctx, row, at);
}

async function hit(ctx: MutationCtx, bucket: string, windowStart: number) {
  const row = await countOf(ctx, bucket, windowStart);
  if (row) {
    await ctx.db.patch(row._id, { count: row.count + 1 });
    return;
  }
  await ctx.db.insert("limits", { bucket, windowStart, count: 1 });
  // An hour window is the longest, so every window has closed by then.
  await sweepBy(ctx, windowStart + HOUR);
}

const startOf = (now: number, windowMs: number) => Math.floor(now / windowMs) * windowMs;

function refusal(windowStart: number, windowMs: number, now: number, locked: boolean) {
  const retryAfter = Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000));
  return { refused: "rate_limited" as const, retryAfter, locked };
}

/**
 * Counts one try at `route` from a trusted address, or refuses it without
 * writing anything. A mutation is serializable, so reading the count and
 * then writing it lets no parallel try past.
 */
export async function admit(
  ctx: MutationCtx,
  route: LimitRoute,
  o: { limit?: Limit; ipHash?: string },
  now: number,
): Promise<RateLimited | null> {
  if (!o.limit || o.ipHash === undefined) return null;
  const minute = startOf(now, MINUTE);
  const hour = startOf(now, HOUR);
  const one = bucketsOf(route, o.ipHash);
  if (((await countOf(ctx, one.wrong, hour))?.count ?? 0) >= o.limit.failuresPerIp) {
    return refusal(hour, HOUR, now, true);
  }
  if (((await countOf(ctx, one.tries, minute))?.count ?? 0) >= o.limit.perIp) {
    return refusal(minute, MINUTE, now, false);
  }
  await hit(ctx, one.tries, minute);
  return null;
}

/**
 * A wrong try (a code nobody issued, a key that opens nothing), counted
 * toward its address's lockout. A revoked agent's code was real, so its
 * `agent_unavailable` is not one.
 */
export async function wrongTry(
  ctx: MutationCtx,
  route: LimitRoute,
  o: { limit?: Limit; ipHash?: string },
  now: number,
): Promise<void> {
  if (!o.limit || o.ipHash === undefined) return;
  await hit(ctx, bucketsOf(route, o.ipHash).wrong, startOf(now, HOUR));
}

/**
 * Deletes windows closed an hour or more, oldest first, a batch at a time;
 * runs again at once while there are more, then when the oldest left
 * closes, and stops when none are left (the next new window starts it).
 */
export const sweep = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const job = await ctx.db
      .query("jobs")
      .withIndex("by_name", (q) => q.eq("name", SWEEPER))
      .unique();
    const now = Date.now();
    const closed = await ctx.db
      .query("limits")
      .withIndex("by_window", (q) => q.lte("windowStart", now - HOUR))
      .take(SWEEP_BATCH);
    for (const row of closed) await ctx.db.delete(row._id);
    const oldest =
      closed.length === SWEEP_BATCH
        ? null
        : await ctx.db.query("limits").withIndex("by_window").first();
    const next = closed.length === SWEEP_BATCH ? now : oldest ? oldest.windowStart + HOUR : null;
    if (next === null) {
      if (job) await ctx.db.delete(job._id);
      return null;
    }
    await schedule(ctx, job, next);
    return null;
  },
});
