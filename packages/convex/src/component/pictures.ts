// Who may send a picture of a fix (the spec's "What Wake proves"): the
// machine that runs the check, while it runs. The bytes never come in here;
// the host's own route stores them (client/pictures.ts).
import { v } from "convex/values";
import { query } from "./_generated/server.js";
import { notRunning } from "./proof.js";
import { placeOf } from "./wire.js";

export const uploadable = query({
  args: { key: v.string(), id: v.string() },
  returns: v.union(
    v.object({ id: v.string(), subject: v.string(), agent: v.string() }),
    v.object({ why: v.union(v.literal("not_yours"), v.literal("over")) }),
  ),
  handler: async (ctx, args) => {
    const place = await placeOf(ctx, args.key);
    const found = ctx.db.normalizeId("summonses", args.id);
    const row = found ? await ctx.db.get(found) : null;
    const why = notRunning(row, place._id);
    if (why || !row) return { why: why ?? "not_yours" };
    return { id: row._id, subject: row.subject, agent: row.agent };
  },
});
