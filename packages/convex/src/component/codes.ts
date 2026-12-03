// Pair codes and watch codes, kept alike in two tables so neither opens
// the other's door: stored as a hash, spent once, and few live at a time.
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel.js";
import type { MutationCtx } from "./_generated/server.js";
import { CODE_KEEP_MS } from "./deadlines.js";
import { rateLimited } from "./guards.js";
import { tool } from "./schema.js";
import { checkCodeFor } from "./shape.js";
import { dropAt } from "./upkeep.js";

/** Live codes an agent holds at most, of each kind: each is a chance for a guess to hit. */
export const LIVE_CODES = 3;

export const codeArgs = {
  agent: v.string(),
  agentName: v.string(),
  owner: v.string(),
  scope: v.optional(v.string()),
  tool: v.optional(tool),
  codeHash: v.string(),
  expiresAt: v.number(),
};

/** What a try at a code answers: whose it was, or why not. Not thrown, so the try is counted. */
export const redeemed = v.union(
  v.object({ agent: v.string(), agentName: v.string(), tool: v.optional(tool) }),
  v.object({ refused: v.union(v.literal("code_invalid"), v.literal("agent_unavailable")) }),
  rateLimited,
);

type CodeTable = "codes" | "watchCodes";
export type Code = {
  agent: string;
  agentName: string;
  owner: string;
  scope?: string;
  tool?: Doc<"codes">["tool"];
  codeHash: string;
  expiresAt: number;
};

/** Stores a code, and spends the agent's oldest live ones past `LIVE_CODES`. */
export async function storeCodeIn(ctx: MutationCtx, table: CodeTable, code: Code): Promise<void> {
  checkCodeFor(code);
  const id = await ctx.db.insert(table, code);
  // Deleted an hour after it expires, used or not.
  await dropAt(ctx, table, id, code.expiresAt + CODE_KEEP_MS);
  const now = Date.now();
  const live = await ctx.db
    .query(table)
    .withIndex("by_agent_live", (q) =>
      q.eq("agent", code.agent).eq("usedAt", undefined).gt("expiresAt", now),
    )
    .order("desc")
    .take(LIVE_CODES + 20);
  for (const old of live.slice(LIVE_CODES)) await ctx.db.patch(old._id, { usedAt: now });
}

/** Spends a live code and answers it; null for a wrong, used or expired one. */
export async function spend(
  ctx: MutationCtx,
  table: CodeTable,
  codeHash: string,
  now: number,
): Promise<Code | null> {
  const code = await ctx.db
    .query(table)
    .withIndex("by_code_hash", (q) => q.eq("codeHash", codeHash))
    .unique();
  if (!code || code.usedAt !== undefined || code.expiresAt < now) return null;
  await ctx.db.patch(code._id, { usedAt: now });
  return code;
}

export function answerOf(code: Code) {
  return {
    agent: code.agent,
    agentName: code.agentName,
    ...(code.tool === undefined ? {} : { tool: code.tool }),
  };
}
