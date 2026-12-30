// How a check ends (WAK-32). A person's approval to ship rests on its yes,
// so Wake reads no prose for one: Codex's final message is one JSON object
// of the shape below, which Codex holds the model to (`--output-schema`),
// and Wake holds a yes against what it saw Codex do. A yes names the test it
// ran, and that very command must have failed once and passed once in this
// session; where the app gave a staging address, one of its tools must have
// been called too. Anything missing, doubled or for another commit is no
// answer, and the check failed.
import type { AppCall, CommandRun, Seen } from "./runners/codex-check";

const text = { type: "string" } as const;
function object(properties: Record<string, unknown>): Record<string, unknown> {
  return {
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}
const run = object({ exit_code: { type: "integer" }, result: text });
const orNull = (one: unknown): unknown => ({ anyOf: [one, { type: "null" }] });

/** The final answer's shape, as Codex takes it: every field there, and no other. */
export const ANSWER_SCHEMA = object({
  commit: text,
  verdict: { type: "string", enum: ["yes", "no", "unsure"] },
  reason: text,
  evidence: orNull(
    object({
      test: text,
      command: text,
      without_fix: run,
      with_fix: run,
      staging: orNull(object({ tool: text, result: text })),
    }),
  ),
});

type RunOf = { exit: number; result: string };
export type Evidence = {
  test: string;
  command: string;
  without: RunOf;
  with: RunOf;
  staging: { tool: string; result: string } | null;
};
export type Answer = { pass: boolean; why: string; evidence: Evidence | null };

/** `v` as an object with exactly these fields, or null. */
function exactly(v: unknown, fields: readonly string[]): Record<string, unknown> | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const has = Object.keys(v);
  if (has.length !== fields.length || !fields.every((one) => has.includes(one))) return null;
  return v as Record<string, unknown>;
}

const isSaid = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

function asRun(v: unknown): RunOf | null {
  const one = exactly(v, ["exit_code", "result"]);
  if (!one || !Number.isInteger(one.exit_code) || !isSaid(one.result)) return null;
  return { exit: Number(one.exit_code), result: one.result.trim() };
}

function asEvidence(v: unknown): Evidence | null {
  const one = exactly(v, ["test", "command", "without_fix", "with_fix", "staging"]);
  const without = asRun(one?.without_fix);
  const fixed = asRun(one?.with_fix);
  if (!one || !without || !fixed || !isSaid(one.test) || !isSaid(one.command)) return null;
  const kept = { test: one.test.trim(), command: one.command.trim(), without, with: fixed };
  if (one.staging === null) return { ...kept, staging: null };
  const staging = exactly(one.staging, ["tool", "result"]);
  if (!staging || !isSaid(staging.tool) || !isSaid(staging.result)) return null;
  return { ...kept, staging: { tool: staging.tool.trim(), result: staging.result.trim() } };
}

/**
 * One command whose exit is the test's own: nothing piped, chained, hidden
 * or turned round, which could say 0 for a test that failed. A `cd` into the
 * candidate may come first.
 */
function isPlain(command: string): boolean {
  const alone = command.replace(/^cd [\w./@-]+ && /, "");
  return !/[|;&\n`<>]|\$\(|^\s*!/.test(alone);
}

/** A command without the shell Codex wraps it in, its quoting or its `cd`. */
function bare(command: string): string {
  return command
    .replace(/["'\\]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(\S*\/)?(ba|z)?sh -l?c /, "")
    .replace(/^cd [\w./@-]+ && /, "");
}

/** Whether Codex ran the test itself, once failing and once passing, as the answer says. */
function wasSeen(e: Evidence, runs: readonly CommandRun[]): boolean {
  if (!isPlain(e.command) || e.without.exit === 0 || e.with.exit !== 0) return false;
  const wanted = bare(e.command);
  const exits = runs.filter((one) => bare(one.command) === wanted).map((one) => one.exit);
  return exits.includes(e.without.exit) && exits.includes(0);
}

function wasReplayed(e: Evidence, calls: readonly AppCall[]): boolean {
  return calls.some((one) => one.ok && one.tool === e.staging?.tool);
}

/** The answer `said` is, for `commit`; null for anything short of one Wake can stand behind. */
export function readAnswer(
  said: string | undefined,
  seen: Seen | undefined,
  asked: { commit: string; staging?: string },
): Answer | null {
  let raw: unknown;
  try {
    raw = JSON.parse(said ?? "");
  } catch {
    return null;
  }
  const one = exactly(raw, ["commit", "verdict", "reason", "evidence"]);
  if (!one || one.commit !== asked.commit || !isSaid(one.reason)) return null;
  const why = one.reason.trim();
  const evidence = one.evidence === null ? null : asEvidence(one.evidence);
  // A no needs its reason alone: it ships nothing.
  if (one.verdict === "no") return { pass: false, why, evidence };
  if (one.verdict !== "yes" || !evidence || !seen) return null;
  if (!wasSeen(evidence, seen.commands)) return null;
  if (asked.staging !== undefined && !wasReplayed(evidence, seen.calls)) return null;
  return { pass: true, why, evidence };
}

const MAX_REASON = 300;

/** `yes <commit>: …` or `no <commit>: …`, within the reason's 300 characters. */
export function answerReason(answer: Answer, commit: string, folders: readonly string[]): string {
  const { evidence: e } = answer;
  const proof =
    answer.pass && e
      ? `"${e.test}" failed without the fix (exit ${e.without.exit}) and passed with it, by ${e.command}.${e.staging ? ` Replayed on staging with ${e.staging.tool}.` : ""} `
      : "";
  let told = `${proof}${answer.why}`.replace(/\s+/g, " ");
  // The reason goes to the app, and this machine's folders don't.
  for (const folder of folders) {
    told = told.replaceAll(`${folder}/`, "").replaceAll(folder, "the worktree");
  }
  return `${answer.pass ? "yes" : "no"} ${commit}: ${told}`.slice(0, MAX_REASON);
}

/** The evidence whole, for this machine's log. */
export function evidenceLine(answer: Answer): string {
  const e = answer.evidence;
  if (!e) return `answered no: ${answer.why}`;
  const staging = e.staging ? `; staging, ${e.staging.tool}: ${e.staging.result}` : "";
  return `answered ${answer.pass ? "yes" : "no"}: ${e.command}; without the fix, exit ${e.without.exit}: ${e.without.result}; with it, exit ${e.with.exit}: ${e.with.result}${staging}`;
}

export const NO_ANSWER =
  "The check ended without a yes or a no Wake could stand behind, so it counts as neither.";
