// `wake:toMerge` and `wake:merged` for the host's `convex/wake.ts`, beside
// `exposeApi`'s:
//
//   export const { toMerge, merged } = exposeMerges(components.wake, {
//     list: async (ctx, { owner }) => [ … ],
//     merged: async (ctx, { owner }, { id, outcome }) => { … },
//   });
//
// Once a fix its owner approved is live, Wake's own process merges its pull
// request, on a machine whose owner allowed that (the spec's "What Wake
// merges"). The component checks the place key; whose fix each is, the host
// knows. Leave them out and a person merges.
import {
  type GenericDataModel,
  type GenericMutationCtx,
  type GenericQueryCtx,
  mutationGeneric,
  queryGeneric,
} from "convex/server";
import { v } from "convex/values";
import type { ComponentApi } from "../component/_generated/component.js";
import { type LiveFix, type MergeOutcome, readOutcome } from "../component/merges.js";

export {
  type LiveFix,
  type MergeOutcome,
  mergeOutcome,
  type NotMerged,
  sameOutcome,
  settles,
} from "../component/merges.js";

/** Whose machine asks: the agent it is paired with and that agent's owner, as you gave them. */
export type MergeHolder = { agent: string; owner: string; scope?: string };

/** Wake reads this many of a list. */
const MOST = 20;

export type MergeHooks<DataModel extends GenericDataModel> = {
  /**
   * The fixes of `who.owner` alone that are live and that nothing has
   * settled yet (`settles`), oldest first. List one only once the owner
   * approved exactly `head` and it is live and well: Wake merges what is here.
   */
  list: (ctx: GenericQueryCtx<DataModel>, who: MergeHolder) => Promise<LiveFix[]>;
  /**
   * What became of one, kept in the same transaction. True once it is kept
   * or when the same one already is (`sameOutcome`); false when there is no
   * such fix of `who.owner`'s, or another outcome has settled it. Once one
   * `settles` it, list it no more. `rights` doesn't: show it to the owner,
   * go on listing the fix, and let any other outcome take its place.
   */
  merged: (
    ctx: GenericMutationCtx<DataModel>,
    who: MergeHolder,
    one: { id: string; outcome: MergeOutcome },
  ) => Promise<boolean>;
};

export function exposeMerges<DataModel extends GenericDataModel = GenericDataModel>(
  component: ComponentApi,
  host: MergeHooks<DataModel>,
) {
  return {
    toMerge: queryGeneric({
      args: { key: v.string() },
      handler: async (ctx: GenericQueryCtx<DataModel>, args): Promise<LiveFix[]> => {
        const who = await ctx.runQuery(component.merges.holder, args);
        return (await host.list(ctx, who)).slice(0, MOST);
      },
    }),
    merged: mutationGeneric({
      // Any value, so that one the spec refuses gets its answer and not an error.
      args: { key: v.string(), id: v.string(), outcome: v.any() },
      handler: async (
        ctx: GenericMutationCtx<DataModel>,
        { key, id, outcome: sent },
      ): Promise<{ taken: boolean }> => {
        const who = await ctx.runQuery(component.merges.holder, { key });
        const outcome = readOutcome(sent);
        return { taken: outcome !== null && (await host.merged(ctx, who, { id, outcome })) };
      },
    }),
  };
}
