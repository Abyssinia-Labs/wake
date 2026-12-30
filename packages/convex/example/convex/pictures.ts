// Pictures of a fix on staging: one object with both halves, which `http.ts`
// gives to the route that takes them and `wake.ts` to `prove`. A picture is
// here before the proof that names it, which can fail to come: `sweep`
// removes those.
import { internalMutationGeneric } from "convex/server";
import { type GenericId, v } from "convex/values";
import { type PictureHooks, type PictureProof, sameProof } from "../../src/client/index.js";
import { internal } from "./_generated/api.js";

export const pictures: PictureHooks = {
  store: async (ctx, { id }, jpeg) => {
    const file = await ctx.storage.store(jpeg);
    let kept = false;
    try {
      kept = await ctx.runMutation(internal.pictures.remember, { check: id, file });
      return kept ? file : null;
    } finally {
      // Also when that failed: no sweep finds a file without its row.
      if (!kept) await ctx.storage.delete(file);
    }
  },
  keep: async (ctx, { id, proof }) => {
    const sent = await ctx.db
      .query("pictures")
      .filter((q) => q.eq(q.field("check"), id))
      .collect();
    const named = [proof.before, proof.after].flatMap((side) => (side ? [side.picture] : []));
    // Only what the route kept for this very check.
    const ours = sent.filter((one) => named.includes(one.file as string));
    if (ours.length !== named.length) return false;
    const kept = await ctx.db
      .query("pages")
      .filter((q) => q.eq(q.field("check"), id))
      .first();
    if (kept) return sameProof(kept.proof as PictureProof, proof);
    await ctx.db.insert("pages", { check: id, proof });
    for (const one of ours) await ctx.db.patch(one._id as GenericId<"pictures">, { named: true });
    return true;
  },
};

/** Remembers which check a picture was for, at most two for each. */
export const remember = internalMutationGeneric({
  args: { check: v.string(), file: v.string() },
  handler: async (ctx, { check, file }): Promise<boolean> => {
    const sent = await ctx.db
      .query("pictures")
      .filter((q) => q.eq(q.field("check"), check))
      .collect();
    if (sent.length >= 2) return false;
    await ctx.db.insert("pictures", { check, file, named: false });
    return true;
  },
});

/** Longer than any check lasts, so that no proof can still name what is older. */
const AFTER_MS = 2 * 24 * 60 * 60_000;

/** Run by `crons.ts`. Not `onEnded`'s work: a picture can arrive just as its check ends. */
export const sweep = internalMutationGeneric({
  args: {},
  handler: async (ctx): Promise<number> => {
    const old = await ctx.db
      .query("pictures")
      .withIndex("by_creation_time", (q) => q.lt("_creationTime", Date.now() - AFTER_MS))
      .filter((q) => q.eq(q.field("named"), false))
      .take(50);
    for (const one of old) {
      // One that is gone already would stop it here each time.
      if (await ctx.storage.getUrl(one.file as string))
        await ctx.storage.delete(one.file as string);
      await ctx.db.delete(one._id);
    }
    return old.length;
  },
});
