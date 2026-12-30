// What Wake itself saw of a check's test (the spec's "What Wake proves"):
// `wake:prove`, optional as `wake:started` is. Only Wake calls it, with the
// place key, for the run it goes with; the agent has no way to.
import { makeFunctionReference } from "convex/server";
import { ContractError, isLabel, isRecord } from "./contract";

/** How the test ended on one commit: `failed` is an assertion that didn't hold, and nothing else. */
export type ProofSide = { commit: string; result: "passed" | "failed"; output?: string };
/**
 * What the fix did to the tests that were there before it, by name and
 * unjudged: test files, their helpers, snapshots and settings. `more` is how
 * many beside these; none and 0 mean that it left them alone.
 */
export type Earlier = { files: { path: string; how: "changed" | "removed" }[]; more: number };
export type Proof = {
  what: "test";
  /** The file and the one test in it: `src/save.test.ts > saves twice`. */
  name: string;
  /** What ran, and how often. */
  detail?: string;
  earlier: Earlier;
  /** On the version that broke, and on the fix. */
  before: ProofSide;
  after: ProofSide;
};

/** What staging answered on one commit: `status` as it came, judged by nobody. */
export type RequestSide = { commit: string; status: number; output?: string };
/** A GET or HEAD that Wake made on a staging its owner listed (prove/request.ts). */
export type RequestProof = {
  what: "request";
  /** The method and the path: `GET /api/orders`. */
  name: string;
  detail?: string;
  /** Only where a staging still ran the version that broke. */
  before?: RequestSide;
  after: RequestSide;
};
/** A picture of one commit, by the id the app gave it when Wake sent it. */
export type PictureProofSide = { commit: string; picture: string };
/** A page Wake opened on such a staging and photographed (prove/picture.ts). */
export type PictureProof = {
  what: "picture";
  /** The page's path: `/orders`. */
  name: string;
  detail?: string;
  before?: PictureProofSide;
  after: PictureProofSide;
};
export type AnyProof = Proof | RequestProof | PictureProof;

/** What the app takes of each, in characters. */
export const PROOF_NAME = 200;
export const PROOF_DETAIL = 120;
export const PROOF_OUTPUT = 2_000;
/** And of the tests from before: how many files, and of each path. */
export const PROOF_FILES = 20;
export const PROOF_PATH = 200;

export const proveRef = makeFunctionReference<
  "mutation",
  { key: string; id: string; proof: AnyProof },
  unknown
>("wake:prove");

/** The app's own id for a picture it took, or why it took none. */
export function asPicture(v: unknown): { picture: string } | { why: string } {
  if (isRecord(v) && typeof v.picture === "string" && /^[!-~]{1,128}$/.test(v.picture)) {
    return { picture: v.picture };
  }
  if (isRecord(v) && v.taken === false && isLabel(v.why)) return { why: v.why };
  throw new ContractError("wake/v1/prove/picture");
}

/** The app has the proof, or says why it won't take it. */
export type Taken = { taken: true } | { taken: false; why: string };

export function asTaken(v: unknown): Taken {
  if (isRecord(v) && v.taken === true) return { taken: true };
  if (isRecord(v) && v.taken === false) {
    return { taken: false, why: isLabel(v.why) ? v.why : "it didn't say why" };
  }
  throw new ContractError("wake:prove");
}
