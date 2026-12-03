// How a summons ends, whoever ends it: its run's finish, the host's settle,
// the owner's no, a revoked agent, a forgotten place, or a deadline. One
// place for it, so every ending does the same upkeep.
import type { Doc } from "./_generated/dataModel.js";
import type { MutationCtx } from "./_generated/server.js";

export type Ended = "done" | "failed" | "dropped";

/** Ends `row` as `state`, with a reason people read; a run's end is its finish. */
export async function endSummons(
  ctx: MutationCtx,
  row: Doc<"summonses">,
  state: Ended,
  reason: string | undefined,
  now: number,
): Promise<void> {
  await ctx.db.patch(row._id, {
    state,
    updatedAt: now,
    ...(reason ? { reason: reason.slice(0, 300) } : {}),
    ...(row.state === "claimed" ? { finishedAt: now } : {}),
  });
}
