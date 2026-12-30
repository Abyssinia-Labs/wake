// What a check's machine saw of its test (the spec's "What Wake proves"):
// what `wake:prove` may carry, and which proof goes with which check. The
// same rules as `@abyssinia-labs/wake-server`'s.
import { type IncidentInfo, isIncident } from "./incidents.js";

/** How the test ended on one commit; `failed` is an assertion that didn't hold. */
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

/** Why a proof isn't taken: every one of them a value, never an error. */
export type ProofRefusal = "not_yours" | "over" | "commit" | "shape" | "other_proof";
export type ProofTaken = { taken: true } | { taken: false; why: ProofRefusal };

const COMMIT = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const MAX_NAME = 200;
const MAX_DETAIL = 120;
const MAX_OUTPUT = 2_000;

type Fields = Record<string, unknown>;

/** `v` as an object with no field but these, or null. */
function fieldsOf(v: unknown, known: readonly string[]): Fields | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  return Object.keys(v).every((one) => known.includes(one)) ? (v as Fields) : null;
}

const isLine = (v: unknown, most: number): v is string =>
  typeof v === "string" && v.trim() !== "" && v.length <= most && !HIDDEN.test(v);

/** A test's output keeps its lines and tabs, and nothing else nobody sees. */
const isOutput = (v: unknown): v is string =>
  typeof v === "string" && v.length <= MAX_OUTPUT && !HIDDEN.test(v.replace(/[\n\t]/g, ""));

function sideOf(v: unknown): ProofSide | null {
  const one = fieldsOf(v, ["commit", "result", "output"]);
  if (!one || typeof one.commit !== "string" || !COMMIT.test(one.commit)) return null;
  if (one.result !== "passed" && one.result !== "failed") return null;
  if (one.output !== undefined && !isOutput(one.output)) return null;
  const { commit, result, output } = one;
  return { commit, result, ...(output === undefined ? {} : { output }) };
}

/** A proof as it was sent, once all of it is as the spec has it; null for anything else. */
export function readProof(v: unknown): Proof | null {
  const one = fieldsOf(v, ["what", "name", "detail", "before", "after"]);
  if (one?.what !== "test" || !isLine(one.name, MAX_NAME)) return null;
  if (one.detail !== undefined && !isLine(one.detail, MAX_DETAIL)) return null;
  const [before, after] = [sideOf(one.before), sideOf(one.after)];
  if (!before || !after) return null;
  const { name, detail } = one;
  return { what: "test", name, ...(detail === undefined ? {} : { detail }), before, after };
}

type Row = { kind: string; state: string; place?: string; incident?: IncidentInfo };

/** The proof when it goes with a check that `place` is running now, or why it doesn't. */
export function proofFor(
  row: Row | null,
  place: string,
  sent: unknown,
): { proof: Proof } | { why: Exclude<ProofRefusal, "other_proof"> } {
  if (!row || row.place !== place || !isIncident(row.kind) || row.incident?.base === undefined) {
    return { why: "not_yours" };
  }
  if (row.state !== "claimed") return { why: "over" };
  const proof = readProof(sent);
  if (!proof) return { why: "shape" };
  const { base, commit } = row.incident;
  return proof.before.commit === base && proof.after.commit === commit
    ? { proof }
    : { why: "commit" };
}

const sameSide = (a: ProofSide, b: ProofSide): boolean =>
  a.commit === b.commit && a.result === b.result && a.output === b.output;

/** Whether two are the same, as when Wake sends one again after an answer that got lost. */
export function sameProof(a: Proof, b: Proof): boolean {
  return (
    a.what === b.what &&
    a.name === b.name &&
    a.detail === b.detail &&
    sameSide(a.before, b.before) &&
    sameSide(a.after, b.after)
  );
}
