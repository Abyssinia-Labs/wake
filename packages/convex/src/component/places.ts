// Places and pairing (the spec's "Pairing"). The secrets are made and
// hashed by the caller, in an action or HTTP action (keys.ts says why);
// these store and compare hashes only.
import { v } from "convex/values";
import { mutation, query } from "./_generated/server.js";
import { answerOf, codeArgs, redeemed, spend, storeCodeIn } from "./codes.js";
import { admit, limitArgs, rateLimited, wrongTry } from "./limits.js";
import { tool } from "./schema.js";

/** A host's pair code for its agent: the hash, kept ten minutes, one use. */
export const storeCode = mutation({
  args: codeArgs,
  returns: v.null(),
  handler: async (ctx, args) => {
    await storeCodeIn(ctx, "codes", args);
    return null;
  },
});

/**
 * `POST /wake/v1/pair`: one use of a live code makes the place. A refusal
 * is answered, not thrown, so the try stays counted (limits.ts).
 */
export const pair = mutation({
  args: {
    codeHash: v.string(),
    keyHash: v.string(),
    machine: v.string(),
    platform: v.string(),
    ...limitArgs,
  },
  returns: redeemed,
  handler: async (ctx, args) => {
    const now = Date.now();
    const limited = await admit(ctx, "pair", args, now);
    if (limited) return limited;
    const code = await spend(ctx, "codes", args.codeHash, now);
    if (!code) {
      await wrongTry(ctx, "pair", args, now);
      return { refused: "code_invalid" as const };
    }
    await ctx.db.insert("places", {
      agent: code.agent,
      owner: code.owner,
      ...(code.scope === undefined ? {} : { scope: code.scope }),
      ...(code.tool === undefined ? {} : { tool: code.tool }),
      machine: args.machine,
      platform: args.platform,
      keyHash: args.keyHash,
      pairedAt: now,
    });
    return answerOf(code);
  },
});

/**
 * `POST /wake/v1/forget` with a place key or a watch key, in one mutation
 * and inside forget's limits: `unpaired` when the key opened nothing.
 */
export const forgetKey = mutation({
  args: { keyHash: v.string(), ...limitArgs },
  returns: v.union(
    v.object({ result: v.union(v.literal("forgotten"), v.literal("unpaired")) }),
    rateLimited,
  ),
  handler: async (ctx, args) => {
    const now = Date.now();
    const limited = await admit(ctx, "forget", args, now);
    if (limited) return limited;
    for (const table of ["places", "devices"] as const) {
      const row = await ctx.db
        .query(table)
        .withIndex("by_key_hash", (q) => q.eq("keyHash", args.keyHash))
        .unique();
      if (row && row.forgottenAt === undefined) {
        await ctx.db.patch(row._id, { forgottenAt: now });
        return { result: "forgotten" as const };
      }
    }
    await wrongTry(ctx, "forget", args, now);
    return { result: "unpaired" as const };
  },
});

/** The key stops working. False when it already had. `forgetKey` is the route's. */
export const forget = mutation({
  args: { keyHash: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const place = await ctx.db
      .query("places")
      .withIndex("by_key_hash", (q) => q.eq("keyHash", args.keyHash))
      .unique();
    if (!place || place.forgottenAt !== undefined) return false;
    await ctx.db.patch(place._id, { forgottenAt: Date.now() });
    return true;
  },
});

const placeView = v.object({
  id: v.string(),
  machine: v.string(),
  platform: v.string(),
  tool: v.optional(tool),
  pairedAt: v.number(),
  lastSeenAt: v.optional(v.number()),
});

/** The machines an agent can be started on, for the host's screens. */
export const list = query({
  args: { agent: v.string() },
  returns: v.array(placeView),
  handler: async (ctx, args) => {
    const places = await ctx.db
      .query("places")
      .withIndex("by_agent", (q) => q.eq("agent", args.agent))
      .take(100);
    return places
      .filter((place) => place.forgottenAt === undefined)
      .map((place) => ({
        id: place._id,
        machine: place.machine,
        platform: place.platform,
        ...(place.tool === undefined ? {} : { tool: place.tool }),
        pairedAt: place.pairedAt,
        ...(place.lastSeenAt === undefined ? {} : { lastSeenAt: place.lastSeenAt }),
      }));
  },
});

/** Forget one machine from a screen; the host checks who may. */
export const remove = mutation({
  args: { agent: v.string(), place: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("places", args.place);
    const place = id ? await ctx.db.get(id) : null;
    if (!place || place.agent !== args.agent || place.forgottenAt !== undefined) return false;
    await ctx.db.patch(place._id, { forgottenAt: Date.now() });
    return true;
  },
});

/**
 * An agent the host revoked: its places and devices stop working, its
 * codes can't be used, and what waits for it is dropped. Call it wherever
 * the host revokes the agent, in the same mutation.
 */
export const revokeAgent = mutation({
  args: { agent: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    for (const table of ["places", "devices"] as const) {
      for (const row of await ctx.db
        .query(table)
        .withIndex("by_agent", (q) => q.eq("agent", args.agent))
        .take(500)) {
        if (row.forgottenAt === undefined) await ctx.db.patch(row._id, { forgottenAt: now });
      }
    }
    for (const table of ["codes", "watchCodes"] as const) {
      for (const code of await ctx.db
        .query(table)
        .withIndex("by_agent", (q) => q.eq("agent", args.agent))
        .take(500)) {
        if (code.usedAt === undefined) await ctx.db.patch(code._id, { usedAt: now });
      }
    }
    for (const waiting of ["asking", "open"] as const) {
      for (const row of await ctx.db
        .query("summonses")
        .withIndex("by_agent_state", (q) => q.eq("agent", args.agent).eq("state", waiting))
        .take(500)) {
        await ctx.db.patch(row._id, {
          state: "dropped",
          reason: "The agent was revoked.",
          updatedAt: now,
        });
      }
    }
    return null;
  },
});
