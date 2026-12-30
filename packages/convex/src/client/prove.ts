// `wake:prove` for the host's `convex/wake.ts`, beside `exposeApi`'s:
//
//   export const prove = exposeProve(components.wake, async (ctx, { id, proof }) => { … });
//
// What a check's machine saw of the fix itself (the spec's "What Wake
// proves"). The component checks the place key and that the proof goes with
// the very check it is running; the host keeps it, in the same transaction.
// Leave it out and Wake keeps its proofs on its machine.
import { type GenericDataModel, type GenericMutationCtx, mutationGeneric } from "convex/server";
import { v } from "convex/values";
import type { ComponentApi } from "../component/_generated/component.js";
import type { AnyProof, Proof, ProofTaken, RequestProof } from "../component/proof.js";

/** A check's summons, its subject and agent as you gave them, and what its machine saw. */
export type ProvedCheck<P extends AnyProof = Proof> = {
  id: string;
  subject: string;
  agent: string;
  proof: P;
};

/**
 * Keeps a proof beside its check, as text for people. Answers true once it
 * is kept or when the same one is already (`sameProof`), and false when
 * another one is: a run has one proof.
 */
export type KeepProof<DataModel extends GenericDataModel> = (
  ctx: GenericMutationCtx<DataModel>,
  check: ProvedCheck,
) => Promise<boolean>;

/** The same for what its machine got from staging: a run has one of each kind. */
export type KeepRequestProof<DataModel extends GenericDataModel> = (
  ctx: GenericMutationCtx<DataModel>,
  check: ProvedCheck<RequestProof>,
) => Promise<boolean>;

/** `keep` takes the test's proof; `o.request` what came from staging, which is refused without it. */
export function exposeProve<DataModel extends GenericDataModel = GenericDataModel>(
  component: ComponentApi,
  keep: KeepProof<DataModel>,
  o: { request?: KeepRequestProof<DataModel> } = {},
) {
  return mutationGeneric({
    args: { key: v.string(), id: v.string(), proof: v.any() },
    handler: async (ctx: GenericMutationCtx<DataModel>, args): Promise<ProofTaken> => {
      const read = await ctx.runQuery(component.wire.provable, args);
      if ("why" in read) return { taken: false, why: read.why };
      const { proof, ...check } = read;
      if (proof.what === "request" && !o.request) return { taken: false, why: "shape" };
      const kept =
        proof.what === "request"
          ? await o.request?.(ctx, { ...check, proof })
          : await keep(ctx, { ...check, proof });
      return kept ? { taken: true } : { taken: false, why: "other_proof" };
    },
  });
}
