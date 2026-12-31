// How a host keeps its own record of a summons in step with the component:
// `ask` summons through `Wake`, and `onEnded` hears every way a summons
// ends (a run's finish, the host's settle, the owner's no, a deadline, a
// forgotten place, a revoked agent), in the same transaction.
import { v } from "convex/values";
import { endedArgs, Wake } from "../../src/client/index.js";
import { components, internal } from "./_generated/api.js";
import { internalMutation, internalQuery, mutation } from "./_generated/server.js";

const wake = new Wake(components.wake, { app: "example", onEnded: internal.tasks.onEnded });

export const ask = mutation({
  args: { agent: v.string(), owner: v.string(), askedBy: v.string(), subject: v.string() },
  returns: v.string(),
  handler: async (ctx, args) =>
    await wake.summon(ctx, {
      ...args,
      kind: "assigned",
      target: { kind: "ticket", ref: "EX-1", url: "https://example.com/t/EX-1" },
      prompt: "Read EX-1, then do what it asks.",
    }),
});

export const close = mutation({
  args: { subject: v.string() },
  returns: v.number(),
  handler: async (ctx, args) =>
    await wake.settle(ctx, { subject: args.subject, state: "dropped", reason: "Closed." }),
});

/** The host's own record: here, a row a test reads back. */
export const onEnded = internalMutation({
  args: endedArgs,
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.insert("ended", args);
    return null;
  },
});

/** The same for what was asked before an upgrade: a real host would tell nobody of these. */
export const onOldEnded = internalMutation({
  args: endedArgs,
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.insert("ended", { ...args, old: true });
    return null;
  },
});

/** Once, after upgrading from a release before 0.5.0. */
export const upgrade = internalMutation({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => await wake.migrate(ctx),
});

export const upgraded = internalQuery({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => await wake.migrated(ctx),
});
