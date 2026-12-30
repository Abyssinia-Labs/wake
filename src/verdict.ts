// How a check ends (WAK-32). Its yes is what it is and no more: a fresh
// agent's opinion on one exact commit, naming the test and the command that
// would show it. Wake vouches for none of it. What Codex says it ran can't
// be told apart from what it did, so nothing here tries to, and the answer
// says so itself (`evidence=none`). Proof is Wake's own to make, by running
// that command (WAK-33). What Wake does hold it to is the shape: the final
// message is one JSON object (`--output-schema`), and prose, a doubled
// field, another commit or an unsure one is no answer.

const text = { type: "string" } as const;
function object(properties: Record<string, unknown>): Record<string, unknown> {
  return {
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}

/** The final answer's shape, as Codex takes it: every field there, and no other. */
export const ANSWER_SCHEMA = object({
  commit: text,
  verdict: { type: "string", enum: ["yes", "no", "unsure"] },
  reason: text,
  test: {
    anyOf: [object({ name: text, command: { type: "array", items: text } }), { type: "null" }],
  },
});

/** The test a yes names, and how to run it: a program and its arguments, never a line for a shell. */
export type NamedTest = { name: string; command: string[] };
export type Answer = { pass: boolean; why: string; test: NamedTest | null };

/** `v` as an object with exactly these fields, or null. */
function exactly(v: unknown, fields: readonly string[]): Record<string, unknown> | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const has = Object.keys(v);
  if (has.length !== fields.length || !fields.every((one) => has.includes(one))) return null;
  return v as Record<string, unknown>;
}

const isSaid = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/**
 * Whether an object in `json`, which parses, names a field twice. JSON.parse
 * keeps the last and says nothing, so "no" and then "yes" read as a yes.
 */
export function namesTwice(json: string): boolean {
  const open: (Set<string> | null)[] = [];
  for (const [token, name] of json.matchAll(/("(?:[^"\\]|\\.)*")\s*:|"(?:[^"\\]|\\.)*"|[{}[\]]/g)) {
    if (token === "{") open.push(new Set());
    else if (token === "[") open.push(null);
    else if (token === "}" || token === "]") open.pop();
    else if (name !== undefined) {
      const field: string = JSON.parse(name);
      const seen = open.at(-1);
      if (seen?.has(field)) return true;
      seen?.add(field);
    }
  }
  return false;
}

function asTest(v: unknown): NamedTest | null {
  const one = exactly(v, ["name", "command"]);
  if (!one || !isSaid(one.name) || !Array.isArray(one.command)) return null;
  const command: unknown[] = one.command;
  if (!isSaid(command[0]) || !command.every((word) => typeof word === "string")) return null;
  return { name: one.name.trim(), command: command as string[] };
}

/** The answer `said` is, for `commit`; null for anything else. */
export function readAnswer(said: string | undefined, commit: string): Answer | null {
  let raw: unknown;
  try {
    raw = JSON.parse(said ?? "");
  } catch {
    return null;
  }
  if (namesTwice(said ?? "")) return null;
  const one = exactly(raw, ["commit", "verdict", "reason", "test"]);
  if (!one || one.commit !== commit || !isSaid(one.reason)) return null;
  const why = one.reason.trim();
  const test = one.test === null ? null : asTest(one.test);
  // A no needs its reason alone: it ships nothing.
  if (one.verdict === "no") return { pass: false, why, test };
  return one.verdict === "yes" && test ? { pass: true, why, test } : null;
}

const MAX_REASON = 300;

/** The command as a line for people. */
function shown(command: readonly string[]): string {
  return command
    .map((word) => (/^[\w./:@=+-]+$/.test(word) ? word : JSON.stringify(word)))
    .join(" ");
}

/** `yes <commit> evidence=none: …` or the same with no, on one line of at most 300 characters. */
export function answerReason(answer: Answer, commit: string, folders: readonly string[]): string {
  const named =
    answer.pass && answer.test
      ? `The test is "${answer.test.name}" (${shown(answer.test.command)}). `
      : "";
  let told = `${named}${answer.why}`
    // An app takes no invisible character in an answer.
    .replace(/\p{Cf}/gu, "")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
  // The reason goes to the app, and this machine's folders don't.
  for (const folder of folders) {
    told = told.replaceAll(`${folder}/`, "").replaceAll(folder, "the worktree");
  }
  return `${answer.pass ? "yes" : "no"} ${commit} evidence=none: ${told}`.slice(0, MAX_REASON);
}

/** The answer whole, for this machine's log. */
export function answerLine(answer: Answer): string {
  const test = answer.test ? `; names ${answer.test.name}: ${shown(answer.test.command)}` : "";
  return `answered ${answer.pass ? "yes" : "no"}, its own word: ${answer.why}${test}`;
}

export const NO_ANSWER = "The check ended without a clear yes or no, so it counts as neither.";
