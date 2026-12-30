// What a check's machine saw of the fix itself (the spec's "What Wake proves"):
// what `wake:prove` may carry, and which proof goes with which check. The
// same rules as `@abyssinia-labs/wake-server`'s.
import { type IncidentInfo, isIncident } from "./incidents.js";

/** How the test ended on one commit; `failed` is an assertion that didn't hold. */
export type ProofSide = { commit: string; result: "passed" | "failed"; output?: string };
/**
 * What the fix did to the tests that were there before it: the test files,
 * helpers, snapshots and settings it changed or removed, by name, and how
 * many more there are. For a person to read; Wake judges none of it.
 */
export type Earlier = { files: { path: string; how: "changed" | "removed" }[]; more: number };
export type Proof = {
  what: "test";
  /** The file, and the one test in it. */
  name: string;
  /** What ran, and how often. */
  detail?: string;
  earlier: Earlier;
  /** On the version that broke, and on the fix. */
  before: ProofSide;
  after: ProofSide;
};

/** What staging answered on one commit, as it came. */
export type RequestSide = { commit: string; status: number; output?: string };
/**
 * A GET or HEAD that Wake made on a staging the machine's owner listed. It
 * says what came back and judges nothing: never ship on it alone.
 */
export type RequestProof = {
  what: "request";
  /** The method and the path: `GET /api/orders`. */
  name: string;
  /** How often, and on which versions. */
  detail?: string;
  /** Only where a staging still ran the version that broke. */
  before?: RequestSide;
  after: RequestSide;
};
export type AnyProof = Proof | RequestProof;

/** Why a proof isn't taken: every one of them a value, never an error. */
export type ProofRefusal = "not_yours" | "over" | "commit" | "shape" | "other_proof";
export type ProofTaken = { taken: true } | { taken: false; why: ProofRefusal };

const COMMIT = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
/** A path on the staging that was asked: `//host/…`, or one with a backslash, reads as another host. */
const REQUEST = /^(?:GET|HEAD) \/(?!\/)[^\\]*$/;
const MAX_NAME = 200;
const MAX_DETAIL = 120;
const MAX_OUTPUT = 2_000;
const MAX_FILES = 20;
const MAX_PATH = 200;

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

function earlierOf(v: unknown): Earlier | null {
  const one = fieldsOf(v, ["files", "more"]);
  if (!one || !Array.isArray(one.files) || one.files.length > MAX_FILES) return null;
  const { more } = one;
  if (typeof more !== "number" || !Number.isSafeInteger(more) || more < 0) return null;
  const files: Earlier["files"] = [];
  for (const file of one.files) {
    const named = fieldsOf(file, ["path", "how"]);
    if (!named || !isLine(named.path, MAX_PATH)) return null;
    if (named.how !== "changed" && named.how !== "removed") return null;
    files.push({ path: named.path, how: named.how });
  }
  return { files, more };
}

function requestSideOf(v: unknown): RequestSide | null {
  const one = fieldsOf(v, ["commit", "status", "output"]);
  if (!one || typeof one.commit !== "string" || !COMMIT.test(one.commit)) return null;
  const { commit, status, output } = one;
  if (typeof status !== "number" || !Number.isInteger(status)) return null;
  if (status < 100 || status > 599) return null;
  if (output !== undefined && !isOutput(output)) return null;
  return { commit, status, ...(output === undefined ? {} : { output }) };
}

function readRequest(v: unknown): RequestProof | null {
  const one = fieldsOf(v, ["what", "name", "detail", "before", "after"]);
  if (!one || !isLine(one.name, MAX_NAME) || !REQUEST.test(one.name)) return null;
  if (one.detail !== undefined && !isLine(one.detail, MAX_DETAIL)) return null;
  const after = requestSideOf(one.after);
  const before = one.before === undefined ? undefined : requestSideOf(one.before);
  if (!after || before === null) return null;
  const { name, detail } = one;
  return {
    what: "request",
    name,
    ...(detail === undefined ? {} : { detail }),
    ...(before ? { before } : {}),
    after,
  };
}

/** A proof as it was sent, once all of it is as the spec has it; null for anything else. */
export function readProof(v: unknown): AnyProof | null {
  return (v as { what?: unknown } | null | undefined)?.what === "request"
    ? readRequest(v)
    : readTest(v);
}

function readTest(v: unknown): Proof | null {
  const one = fieldsOf(v, ["what", "name", "detail", "earlier", "before", "after"]);
  if (one?.what !== "test" || !isLine(one.name, MAX_NAME)) return null;
  if (one.detail !== undefined && !isLine(one.detail, MAX_DETAIL)) return null;
  const [earlier, before, after] = [earlierOf(one.earlier), sideOf(one.before), sideOf(one.after)];
  if (!earlier || !before || !after) return null;
  const { name, detail } = one;
  return {
    what: "test",
    name,
    ...(detail === undefined ? {} : { detail }),
    earlier,
    before,
    after,
  };
}

type Row = { kind: string; state: string; place?: string; incident?: IncidentInfo };

/** The proof when it goes with a check that `place` is running now, or why it doesn't. */
export function proofFor(
  row: Row | null,
  place: string,
  sent: unknown,
): { proof: AnyProof } | { why: Exclude<ProofRefusal, "other_proof"> } {
  if (!row || row.place !== place || !isIncident(row.kind) || row.incident?.base === undefined) {
    return { why: "not_yours" };
  }
  if (row.state !== "claimed") return { why: "over" };
  const proof = readProof(sent);
  if (!proof) return { why: "shape" };
  const { base, commit } = row.incident;
  return (proof.before?.commit ?? base) === base && proof.after.commit === commit
    ? { proof }
    : { why: "commit" };
}

const sameSide = (a: ProofSide, b: ProofSide): boolean =>
  a.commit === b.commit && a.result === b.result && a.output === b.output;

const sameRequestSide = (a: RequestSide | undefined, b: RequestSide | undefined): boolean =>
  a?.commit === b?.commit && a?.status === b?.status && a?.output === b?.output;

const sameEarlier = (a: Earlier, b: Earlier): boolean =>
  a.more === b.more &&
  a.files.length === b.files.length &&
  a.files.every((one, i) => one.path === b.files[i]?.path && one.how === b.files[i]?.how);

/** Whether two are the same, as when Wake sends one again after an answer that got lost. */
export function sameProof(a: AnyProof, b: AnyProof): boolean {
  if (a.name !== b.name || a.detail !== b.detail) return false;
  if (a.what === "request") {
    if (b.what !== "request") return false;
    return sameRequestSide(a.before, b.before) && sameRequestSide(a.after, b.after);
  }
  if (b.what === "request") return false;
  return (
    sameEarlier(a.earlier, b.earlier) && sameSide(a.before, b.before) && sameSide(a.after, b.after)
  );
}
