// The functions Wake calls, and the ones a device that watches calls, under
// the names wake/v1 gives them.
import { internalMutationGeneric } from "convex/server";
import { v } from "convex/values";
import {
  exposeApi,
  exposeProve,
  exposeWatchApi,
  type PictureProof,
  type Proof,
  type RequestProof,
  sameProof,
} from "../../src/client/index.js";
import { components } from "./_generated/api.js";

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
    // And a page there: the pictures are those its route kept for this check.
    picture: async (ctx, { id, proof }) => {
      const sent = await ctx.db
        .query("pictures")
        .filter((q) => q.eq(q.field("check"), id))
        .collect();
      const known = (side?: { picture: string }) =>
        !side || sent.some((one) => one.file === side.picture);
      if (!known(proof.before) || !known(proof.after)) return false;
      const kept = await ctx.db
        .query("pages")
        .filter((q) => q.eq(q.field("check"), id))
        .first();
      if (kept) return sameProof(kept.proof as PictureProof, proof);
      await ctx.db.insert("pages", { check: id, proof });
      return true;
    },
  },
);
// The example has no plans, so devices and alerts are included.
export const { runs, answer, places, watching, push, activity } = exposeWatchApi(components.wake, {
  app: "example",
});

/** Remembers which check a picture was for, at most two for each. */
export const keepPicture = internalMutationGeneric({
  args: { check: v.string(), file: v.string() },
  handler: async (ctx, { check, file }): Promise<boolean> => {
    const sent = await ctx.db
      .query("pictures")
      .filter((q) => q.eq(q.field("check"), check))
      .collect();
    if (sent.length >= 2) return false;
    await ctx.db.insert("pictures", { check, file });
    return true;
  },
});
