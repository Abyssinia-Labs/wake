// The functions Wake calls, and the ones a device that watches calls, under
// the names wake/v1 gives them.
import {
  exposeApi,
  exposeProve,
  exposeWatchApi,
  type Proof,
  type RequestProof,
  sameProof,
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
// The example has no plans, so devices and alerts are included.
export const { runs, answer, places, watching, push, activity } = exposeWatchApi(components.wake, {
  app: "example",
});
