// How a summons ends, whoever ends it: its run's finish, the host's settle,
// the owner's no, a revoked agent, a forgotten place, or a deadline. One
// place for it, so every ending does the same upkeep.
import type { Doc } from "./_generated/dataModel.js";
import type { MutationCtx } from "./_generated/server.js";
import { ENDED_KEEP_MS } from "./deadlines.js";
import { tellHost } from "./tell.js";
import { dropAt } from "./upkeep.js";
import type { EndedSummons } from "./views.js";

export type Ended = "done" | "failed" | "dropped";

/**
 * The prompt a winning claim hands the agent, taken off the component:
 * nobody reads it again. A summons made before 0.5.0 has it on its row.
 */
export async function takePrompt(ctx: MutationCtx, row: Doc<"summonses">): Promise<string> {
  const kept = await ctx.db
    .query("prompts")
    .withIndex("by_summons", (q) => q.eq("summons", row._id))
    .first();
  if (kept) await ctx.db.delete(kept._id);
  if (row.prompt !== undefined) await ctx.db.patch(row._id, { prompt: undefined });
  return kept?.text ?? row.prompt ?? "";
}

/** Ends `row` as `state`, with a reason people read; a run's end is its finish. */
export async function endSummons(
  ctx: MutationCtx,
  row: Doc<"summonses">,
  state: Ended,
  reason: string | undefined,
  now: number,
): Promise<void> {
  const dropAtTime = now + ENDED_KEEP_MS;
  await ctx.db.patch(row._id, {
    state,
    updatedAt: now,
    // Its one job now is its deletion; a wait's job finds itself stale.
    dueAt: dropAtTime,
    ...(reason ? { reason: reason.slice(0, 300) } : {}),
    ...(row.state === "claimed" ? { finishedAt: now } : {}),
  });
  // A claim took its prompt already, unless it was made before 0.5.0.
  if (row.state !== "claimed" || row.prompt !== undefined) await takePrompt(ctx, row);
  // Kept for the host's lists a while, then deleted (deadlines.ts).
  await dropAt(ctx, "summonses", row._id, dropAtTime);
  // The host's own record of the summons (a task's "live") moves with ours;
  // a host that fails is tried again, and the end stands (tell.ts).
  if (row.onEnded !== undefined) {
    const ended: EndedSummons = {
      id: row._id,
      subject: row.subject,
      agent: row.agent,
      state,
      ...(reason ? { reason: reason.slice(0, 300) } : {}),
    };
    await tellHost(ctx, row.onEnded, ended);
  }
}
