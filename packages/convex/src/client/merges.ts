// `wake:toMerge` and `wake:merged` for the host's `convex/wake.ts`, beside
// `exposeApi`'s:
//
//   export const { toMerge, merged } = exposeMerges(components.wake, {
//     list: async (ctx, { owner }) => [ … ],
//     merged: async (ctx, { owner }, { id, pull, head, outcome }) => { … },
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
import { type LiveFix, type MergeReport, readReport } from "../component/merges.js";

export {
  type LiveFix,
  type MergeOutcome,
  type MergeReport,
  mergeOutcome,
  type NotMerged,
  sameOutcome,
  settles,
  takes,
  weight,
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
   * A dependency update (`rule: "update"`) needs neither: list it once its
   * pull request is open, where your owner switched that on.
   * It looks again for as long as you list one, so end that some day. When
   * anything in an entry changes, give it a new `id`.
   */
  list: (ctx: GenericQueryCtx<DataModel>, who: MergeHolder) => Promise<LiveFix[]>;
  /**
   * What became of one, kept in the same transaction. False unless there is
   * such a fix of `who.owner`'s with that very `pull` and `head`, and unless
   * its outcome `takes` this one: `merged` replaces any other, however late
   * it comes, and nothing replaces it. True once it is kept. Once one
   * `settles` the fix, list it no more. `rights` doesn't: show it to the
   * owner and go on listing.
   */
  merged: (
    ctx: GenericMutationCtx<DataModel>,
    who: MergeHolder,
    one: MergeReport,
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
      args: {
        key: v.string(),
        id: v.string(),
        pull: v.optional(v.any()),
        head: v.optional(v.any()),
        outcome: v.any(),
      },
      handler: async (
        ctx: GenericMutationCtx<DataModel>,
        { key, id, ...sent },
      ): Promise<{ taken: boolean }> => {
        const who = await ctx.runQuery(component.merges.holder, { key });
        const report = readReport(id, sent);
        return { taken: report !== null && (await host.merged(ctx, who, report)) };
      },
    }),
  };
}
