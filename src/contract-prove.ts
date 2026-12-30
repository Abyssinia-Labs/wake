// What Wake itself saw of a check's test (the spec's "What Wake proves"):
// `wake:prove`, optional as `wake:started` is. Only Wake calls it, with the
// place key, for the run it goes with; the agent has no way to.
import { makeFunctionReference } from "convex/server";
import { ContractError, isLabel, isRecord } from "./contract";

/** How the test ended on one commit: `failed` is an assertion that didn't hold, and nothing else. */
export type ProofSide = { commit: string; result: "passed" | "failed"; output?: string };
export type Proof = {
  what: "test";
  /** The file, and the test in it when one was named. */
  name: string;
  /** What ran, and how often. */
  detail?: string;
  /** On the version that broke, and on the fix. */
  before: ProofSide;
  after: ProofSide;
};

/** What the app takes of each, in characters. */
export const PROOF_NAME = 200;
export const PROOF_DETAIL = 120;
export const PROOF_OUTPUT = 2_000;

export const proveRef = makeFunctionReference<
  "mutation",
  { key: string; id: string; proof: Proof },
  unknown
>("wake:prove");

/** The app has the proof, or says why it won't take it. */
export type Taken = { taken: true } | { taken: false; why: string };

export function asTaken(v: unknown): Taken {
  if (isRecord(v) && v.taken === true) return { taken: true };
  if (isRecord(v) && v.taken === false) {
    return { taken: false, why: isLabel(v.why) ? v.why : "it didn't say why" };
  }
  throw new ContractError("wake:prove");
}
