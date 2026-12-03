// A host app for tests only (not the example): its `onEnded` fails while a
// summons's subject says so, `flaky-<ms>` until that time, so a test can
// watch the component retry it.
import { makeFunctionReference } from "convex/server";
import { v } from "convex/values";
import { type EndedSummons, endedArgs, Wake } from "../../src/client/index.js";
import { components } from "./_generated/api.js";
import { internalMutation, mutation } from "./_generated/server.js";

const wake = new Wake(components.wake, {
  app: "test",
  onEnded: makeFunctionReference<"mutation", EndedSummons>("hosts:onEnded"),
});

export const ask = mutation({
  args: { subject: v.string() },
  returns: v.string(),
  handler: async (ctx, args) =>
    await wake.summon(ctx, {
      agent: "agent-1",
      owner: "ada",
      askedBy: "ada",
      subject: args.subject,
      kind: "assigned",
      target: { kind: "ticket", ref: "T-1", url: "https://example.com/t/1" },
      prompt: "Read T-1.",
    }),
});

export const close = mutation({
  args: { subject: v.string() },
  returns: v.number(),
  handler: async (ctx, args) =>
    await wake.settle(ctx, { subject: args.subject, state: "dropped", reason: "Closed." }),
});

export const onEnded = internalMutation({
  args: endedArgs,
  returns: v.null(),
  handler: async (ctx, args) => {
    const until = Number(args.subject.match(/^flaky-(\d+)$/)?.[1] ?? 0);
    if (Date.now() < until) throw new Error("The host's database is down.");
    await ctx.db.insert("ended", args);
    return null;
  },
});
