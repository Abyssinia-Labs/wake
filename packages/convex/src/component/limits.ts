// Rate limits on the routes anyone on the internet can reach: pair, watch
// and forget. Each guess at a code costs the host an HTTP action and a
// mutation, so tries are counted in fixed windows: in all each minute, the
// cost backstop, and, where the host trusts an address (`clientIp`), per
// address each minute, with wrong tries from one address locking it out
// for the hour. Nothing locks the route for everyone: one attacker could
// hold that shut. Addresses arrive hashed (the route hashes them).
//
// A small table here rather than `@convex-dev/rate-limiter`: a nested
// component is one every host would have to install and configure, and
// three counters a route need no more than this.
import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import type { MutationCtx } from "./_generated/server.js";
import { internalMutation } from "./_generated/server.js";
import { HOUR, type Limit, type LimitRoute, MINUTE, type RateLimited } from "./guards.js";

export { limitArgs, rateLimited } from "./guards.js";

function bucketsOf(route: LimitRoute, ipHash: string | undefined) {
  const all = `${route}:all:m`;
  if (ipHash === undefined) return { all };
  return { all, one: { tries: `${route}:ip:${ipHash}:m`, wrong: `${route}:fail:ip:${ipHash}:h` } };
}

async function countOf(ctx: MutationCtx, bucket: string, windowStart: number) {
  return await ctx.db
    .query("limits")
    .withIndex("by_bucket", (q) => q.eq("bucket", bucket).eq("windowStart", windowStart))
    .unique();
}

async function hit(ctx: MutationCtx, bucket: string, windowStart: number, windowMs: number) {
  const row = await countOf(ctx, bucket, windowStart);
  if (row) {
    await ctx.db.patch(row._id, { count: row.count + 1 });
    return;
  }
  const id = await ctx.db.insert("limits", { bucket, windowStart, count: 1 });
  // Gone when its window is: one deletion a window a bucket, nothing scanned.
  await ctx.scheduler.runAt(windowStart + windowMs, internal.limits.drop, { id });
}

const startOf = (now: number, windowMs: number) => Math.floor(now / windowMs) * windowMs;

function refusal(windowStart: number, windowMs: number, now: number, locked: boolean) {
  const retryAfter = Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000));
  return { refused: "rate_limited" as const, retryAfter, locked };
}

/**
 * Counts one try at `route`, or refuses it without writing anything. The
 * global window is checked first, so a flood from forged addresses is
 * stopped before it makes a row per address. A mutation is serializable,
 * so reading the count and then writing it lets no parallel try past.
 */
export async function admit(
  ctx: MutationCtx,
  route: LimitRoute,
  o: { limit?: Limit; ipHash?: string },
  now: number,
): Promise<RateLimited | null> {
  const limit = o.limit;
  if (!limit) return null;
  const minute = startOf(now, MINUTE);
  const hour = startOf(now, HOUR);
  const { all, one } = bucketsOf(route, o.ipHash);
  if (((await countOf(ctx, all, minute))?.count ?? 0) >= limit.global) {
    return refusal(minute, MINUTE, now, false);
  }
  if (one && ((await countOf(ctx, one.wrong, hour))?.count ?? 0) >= limit.failuresPerIp) {
    return refusal(hour, HOUR, now, true);
  }
  if (one && ((await countOf(ctx, one.tries, minute))?.count ?? 0) >= limit.perIp) {
    return refusal(minute, MINUTE, now, false);
  }
  await hit(ctx, all, minute, MINUTE);
  if (one) await hit(ctx, one.tries, minute, MINUTE);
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
  const { one } = bucketsOf(route, o.ipHash);
  if (!o.limit || !one) return;
  await hit(ctx, one.wrong, startOf(now, HOUR), HOUR);
}

export const drop = internalMutation({
  args: { id: v.id("limits") },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (await ctx.db.get(args.id)) await ctx.db.delete(args.id);
    return null;
  },
});
