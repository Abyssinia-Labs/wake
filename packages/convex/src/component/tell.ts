// The host's `onEnded`, told of every end of a summons, in the same
// transaction as the end. A host mutation that throws changes nothing of
// its own, and the end stands; it is tried again through the scheduler a
// few times, a minute on and doubling, each failure logged with why, so a
// host down for a moment doesn't drift from us for good.
//
// Retried by the scheduler rather than flagged on the row for a sweep to
// find: the retry carries what it needs (the handle and the end), nothing
// scans for rows not told, and the summons row is written no more.
import type { FunctionHandle } from "convex/server";
import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import { internalMutation, type MutationCtx } from "./_generated/server.js";
import { type EndedSummons, endedArgs } from "./views.js";

/** Tries again after the first failure, at most. */
const RETRIES = 5;
const FIRST_WAIT_MS = 60_000;

type Handle = FunctionHandle<"mutation", EndedSummons, unknown>;

/** Calls the host; true when it took. A throw is logged with why. */
async function tryHost(
  ctx: MutationCtx,
  handle: string,
  ended: EndedSummons,
  attempt: number,
): Promise<boolean> {
  try {
    await ctx.runMutation(handle as Handle, ended);
    return true;
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    const next =
      attempt < RETRIES
        ? `trying again in ${(FIRST_WAIT_MS * 2 ** attempt) / 60_000} min`
        : `gave up after ${RETRIES} tries again`;
    console.error(
      `wake: the host's onEnded failed for ${ended.id} (try ${attempt + 1}): ${why}; ${next}.`,
    );
    return false;
  }
}

/** Tells the host, now; on a failure, schedules the next try. */
export async function tellHost(
  ctx: MutationCtx,
  handle: string,
  ended: EndedSummons,
  attempt = 0,
): Promise<void> {
  if (await tryHost(ctx, handle, ended, attempt)) return;
  if (attempt >= RETRIES) return;
  await ctx.scheduler.runAfter(FIRST_WAIT_MS * 2 ** attempt, internal.tell.retryEnded, {
    handle,
    ended,
    attempt: attempt + 1,
  });
}

export const retryEnded = internalMutation({
  args: { handle: v.string(), ended: v.object(endedArgs), attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await tellHost(ctx, args.handle, args.ended, args.attempt);
    return null;
  },
});
