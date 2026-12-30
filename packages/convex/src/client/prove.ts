// `wake:prove` for the host's `convex/wake.ts`, beside `exposeApi`'s:
//
//   export const prove = exposeProve(components.wake, async (ctx, { id, proof }) => { … });
//
// What a check's machine saw of the fix's test (the spec's "What Wake
// proves"). The component checks the place key and that the proof goes with
// the very check it is running; the host keeps it, in the same transaction.
// Leave it out and Wake keeps its proofs on its machine.
import { type GenericDataModel, type GenericMutationCtx, mutationGeneric } from "convex/server";
import { v } from "convex/values";
import type { ComponentApi } from "../component/_generated/component.js";
import type { Proof, ProofTaken } from "../component/proof.js";

/** A check's summons, its subject and agent as you gave them, and what its machine saw. */
export type ProvedCheck = { id: string; subject: string; agent: string; proof: Proof };

/**
 * Keeps a proof beside its check, as text for people. Answers true once it
 * is kept or when the same one is already (`sameProof`), and false when
 * another one is: a run has one proof.
 */
export type KeepProof<DataModel extends GenericDataModel> = (
  ctx: GenericMutationCtx<DataModel>,
  check: ProvedCheck,
) => Promise<boolean>;

export function exposeProve<DataModel extends GenericDataModel = GenericDataModel>(
  component: ComponentApi,
  keep: KeepProof<DataModel>,
) {
  return mutationGeneric({
    args: { key: v.string(), id: v.string(), proof: v.any() },
    handler: async (ctx: GenericMutationCtx<DataModel>, args): Promise<ProofTaken> => {
      const read = await ctx.runQuery(component.wire.provable, args);
      if ("why" in read) return { taken: false, why: read.why };
      return (await keep(ctx, read)) ? { taken: true } : { taken: false, why: "other_proof" };
    },
  });
}
