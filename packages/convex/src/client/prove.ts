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
import type {
  AnyProof,
  PictureProof,
  Proof,
  ProofTaken,
  RequestProof,
} from "../component/proof.js";
import { both, type PictureHooks } from "./pictures.js";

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

/** And for the page it photographed there. Take only ids your route gave for this very check. */
export type KeepPictureProof<DataModel extends GenericDataModel> = (
  ctx: GenericMutationCtx<DataModel>,
  check: ProvedCheck<PictureProof>,
) => Promise<boolean>;

/**
 * `keep` takes the test's proof; `o.request` and `o.pictures` what came from
 * staging, each refused without it. `registerRoutes` needs the same
 * `pictures`, since its route takes the pictures themselves.
 */
export function exposeProve<DataModel extends GenericDataModel = GenericDataModel>(
  component: ComponentApi,
  keep: KeepProof<DataModel>,
  o: { request?: KeepRequestProof<DataModel>; pictures?: PictureHooks<DataModel> } = {},
) {
  const pictures = both(o.pictures);
  return mutationGeneric({
    args: { key: v.string(), id: v.string(), proof: v.any() },
    handler: async (ctx: GenericMutationCtx<DataModel>, args): Promise<ProofTaken> => {
      const read = await ctx.runQuery(component.wire.provable, args);
      if ("why" in read) return { taken: false, why: read.why };
      const { proof, ...check } = read;
      const keeping =
        proof.what === "request"
          ? o.request?.(ctx, { ...check, proof })
          : proof.what === "picture"
            ? pictures?.keep(ctx, { ...check, proof })
            : keep(ctx, { ...check, proof });
      if (keeping === undefined) return { taken: false, why: "shape" };
      const kept = await keeping;
      return kept ? { taken: true } : { taken: false, why: "other_proof" };
    },
  });
}
