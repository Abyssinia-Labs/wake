// The functions Wake calls, and the ones a device that watches calls, under
// the names wake/v1 gives them.
import type { GenericId } from "convex/values";
import {
  exposeApi,
  exposeMerges,
  exposeProve,
  exposeWatchApi,
  type LiveFix,
  type MergeOutcome,
  type Proof,
  type RequestProof,
  sameProof,
  settles,
  takes,
} from "../../src/client/index.js";
import { components } from "./_generated/api.js";
import { pictures } from "./pictures.js";

export const { pending, claim, started, finish, waiting } = exposeApi(components.wake, {
  app: "example",
});
/** What a check's machine saw of the fix's test: the first one it sends is kept. */
export const prove = exposeProve(
  components.wake,
  async (ctx, { id, proof }) => {
    const kept = await ctx.db
      .query("proofs")
      .filter((q) => q.eq(q.field("check"), id))
      .first();
    if (kept) return sameProof(kept.proof as Proof, proof);
    await ctx.db.insert("proofs", { check: id, proof });
    return true;
  },
  {
    // And beside it, what came back from staging.
    request: async (ctx, { id, proof }) => {
      const kept = await ctx.db
        .query("requests")
        .filter((q) => q.eq(q.field("check"), id))
        .first();
      if (kept) return sameProof(kept.proof as RequestProof, proof);
      await ctx.db.insert("requests", { check: id, proof });
      return true;
    },
    // And pictures of a page there.
    pictures,
  },
);
/** The fixes that are live, for Wake to merge, and what became of each: `merged` is kept over any other. */
export const { toMerge, merged } = exposeMerges(components.wake, {
  list: async (ctx, { owner }) => {
    const live = await ctx.db
      .query("fixes")
      .filter((q) => q.and(q.eq(q.field("owner"), owner), q.neq(q.field("settled"), true)))
      .take(20);
    return live.map((row) => ({ id: String(row._id), ...(row.fix as Omit<LiveFix, "id">) }));
  },
  merged: async (ctx, { owner }, { id, pull, head, outcome }) => {
    const row = await ctx.db
      .query("fixes")
      .filter((q) => q.eq(q.field("_id"), id))
      .first();
    const fix = row?.fix as LiveFix | undefined;
    if (row?.owner !== owner || fix?.pull !== pull || fix.head !== head) return false;
    if (!takes(row.outcome as MergeOutcome | undefined, outcome)) return false;
    await ctx.db.patch(row._id as GenericId<"fixes">, { outcome, settled: settles(outcome) });
    return true;
  },
});
// The example has no plans, so devices and alerts are included.
export const { runs, answer, places, watching, push, activity } = exposeWatchApi(components.wake, {
  app: "example",
});
