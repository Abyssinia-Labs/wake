// Devices that watch (the spec's "Devices that watch"), as the host and the
// watch route see them: the watch code, made only for an agent's owner in
// the host's own interface; the device one use of it makes; the owner's
// list of them; and where alerts go. The secrets are made and hashed by
// the caller, in an action or HTTP action, as for places (keys.ts says why).
import { v } from "convex/values";
import { mutation, query } from "./_generated/server.js";
import { answerOf, codeArgs, redeemed, spend, storeCodeIn } from "./codes.js";
import { admit, limitArgs, wrongTry } from "./limits.js";
import { isRevoked } from "./revoke.js";
import { alertKind, platform, pushRegistration } from "./schema.js";
import { isWebPush } from "./shape.js";
import { forgetRow } from "./upkeep.js";

/**
 * A watch code for an agent's owner, signed in to the host: the hash, kept
 * ten minutes, one use. No call of wake/v1 reaches it (principle 5).
 */
export const storeCode = mutation({
  args: codeArgs,
  returns: v.null(),
  handler: async (ctx, args) => {
    await storeCodeIn(ctx, "watchCodes", args);
    return null;
  },
});

/** `POST /wake/v1/watch`: one use of a live watch code makes the device. Refusals as `pair`'s. */
export const watch = mutation({
  args: { codeHash: v.string(), keyHash: v.string(), name: v.string(), platform, ...limitArgs },
  returns: redeemed,
  handler: async (ctx, args) => {
    const now = Date.now();
    const limited = await admit(ctx, "watch", args, now);
    if (limited) return limited;
    const code = await spend(ctx, "watchCodes", args.codeHash, now);
    if (!code) {
      await wrongTry(ctx, "watch", args, now);
      return { refused: "code_invalid" as const };
    }
    if (await isRevoked(ctx, code.agent)) return { refused: "agent_unavailable" as const };
    await ctx.db.insert("devices", {
      agent: code.agent,
      agentName: code.agentName,
      owner: code.owner,
      ...(code.scope === undefined ? {} : { scope: code.scope }),
      ...(code.tool === undefined ? {} : { tool: code.tool }),
      name: args.name,
      platform: args.platform,
      keyHash: args.keyHash,
      madeAt: now,
    });
    return answerOf(code);
  },
});

/** `POST /wake/v1/forget` with a watch key: the device stops watching. False when it already had. */
export const forget = mutation({
  args: { keyHash: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const device = await ctx.db
      .query("devices")
      .withIndex("by_key_hash", (q) => q.eq("keyHash", args.keyHash))
      .unique();
    if (!device || device.forgottenAt !== undefined) return false;
    await forgetRow(ctx, "devices", device, Date.now());
    return true;
  },
});

const deviceView = v.object({
  id: v.string(),
  name: v.string(),
  platform,
  madeAt: v.number(),
  lastSeenAt: v.optional(v.number()),
  /** The alerts it takes (`wake:push`); none until it asks. */
  alerts: v.array(alertKind),
});

/** The devices watching an agent, newest first, for the owner's list in the host. */
export const list = query({
  args: { agent: v.string() },
  returns: v.array(deviceView),
  handler: async (ctx, args) => {
    const devices = await ctx.db
      .query("devices")
      .withIndex("by_agent_forgotten", (q) =>
        q.eq("agent", args.agent).eq("forgottenAt", undefined),
      )
      .order("desc")
      .take(100);
    return devices.map((device) => ({
      id: device._id,
      name: device.name,
      platform: device.platform,
      madeAt: device.madeAt,
      ...(device.lastSeenAt === undefined ? {} : { lastSeenAt: device.lastSeenAt }),
      alerts: device.push?.kinds ?? [],
    }));
  },
});

/** The owner removed a device in the host: its key opens nothing after. The host checks who may. */
export const remove = mutation({
  args: { agent: v.string(), device: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("devices", args.device);
    const device = id ? await ctx.db.get(id) : null;
    if (!device || device.agent !== args.agent || device.forgottenAt !== undefined) return false;
    await forgetRow(ctx, "devices", device, Date.now());
    return true;
  },
});

const { apns, liveActivity, webPush } = pushRegistration.fields;

/**
 * Where an alert of `kind` about the agent goes: each device that asked for
 * that kind, how to reach it, and, given `summons`, that summons's Live
 * Activity token on the device. An alert carries no text (the spec's
 * `wake:push`). The host sends only while its plan includes alerts.
 */
export const alertTargets = query({
  args: { agent: v.string(), kind: alertKind, summons: v.optional(v.string()) },
  returns: v.array(
    v.object({
      device: v.string(),
      platform,
      apns,
      liveActivity,
      webPush,
      activityToken: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, args) => {
    // Past a hundred devices, the rest of a revoked agent's are forgotten a moment later.
    if (await isRevoked(ctx, args.agent)) return [];
    // Newest first, so a new device is never crowded out by old ones.
    const devices = await ctx.db
      .query("devices")
      .withIndex("by_agent_forgotten", (q) =>
        q.eq("agent", args.agent).eq("forgottenAt", undefined),
      )
      .order("desc")
      .take(100);
    const out = [];
    for (const device of devices) {
      const push = device.push;
      if (!push?.kinds.includes(args.kind)) continue;
      // Kept before the push-host rule: an endpoint off the browsers' push
      // services gets nothing, as `wake:push` would refuse it now.
      if (push.webPush && !isWebPush(push.webPush)) continue;
      const activity = device.activities?.find((one) => one.summons === args.summons);
      out.push({
        device: device._id,
        platform: device.platform,
        ...(push.apns ? { apns: push.apns } : {}),
        ...(push.liveActivity ? { liveActivity: push.liveActivity } : {}),
        ...(push.webPush ? { webPush: push.webPush } : {}),
        ...(activity ? { activityToken: activity.token } : {}),
      });
    }
    return out;
  },
});
