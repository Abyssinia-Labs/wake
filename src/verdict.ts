// How a check ends (WAK-32). Its yes is what it is and no more: a fresh
// agent's opinion on one exact commit, naming the test that would show it.
// Wake vouches for none of it. What Codex says it ran can't be told apart
// from what it did, so nothing here tries to, and the answer says so itself
// (`evidence=none`). Proof is Wake's own to make, by running that test
// (prove/prove.ts), and goes to the app by a call of its own. What Wake does
// hold the answer to is the shape: the final message is one JSON object
// (`--output-schema`), and prose, a doubled field, another commit or an
// unsure one is no answer.
import { isTestFile, isTestName, type NamedTest, titleOf } from "./prove/named-test";
import { scrubLine } from "./prove/scrub";
import {
  isRoute,
  isStagingPath,
  isStagingRequest,
  METHODS,
  type StagingRequest,
} from "./prove/staging";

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
    anyOf: [object({ file: text, name: text }), { type: "null" }],
  },
  request: {
    anyOf: [object({ method: { type: "string", enum: METHODS }, path: text }), { type: "null" }],
  },
  picture: {
    anyOf: [object({ path: text, signedIn: { type: "boolean" } }), { type: "null" }],
  },
});

export type Answer = {
  pass: boolean;
  why: string;
  test: NamedTest | null;
  /** What Wake might ask staging itself (prove/request.ts). */
  request: StagingRequest | null;
  /** The page there that Wake might photograph (prove/picture.ts), or that it names one in no way Wake can read. */
  picture: PageNamed | "unread" | null;
};
export type PageNamed = { path: string; signedIn: boolean };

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
  // A file and a name, never how to run them: that is this machine's owner's (prove/setting.ts).
  const one = exactly(v, ["file", "name"]);
  if (!one || typeof one.file !== "string") return null;
  const file = one.file.replace(/^\.\//, "");
  // Both, always: a proof is about one test, and a whole file could hide a skipped one.
  return isTestFile(file) && isTestName(one.name) ? { file, name: one.name.trim() } : null;
}

/** Something to look at beside the test: one Wake wouldn't send is left out, and the answer stands. */
function asRequest(v: unknown): StagingRequest | null {
  const one = exactly(v, ["method", "path"]);
  return isStagingRequest(one) ? { method: one.method, path: one.path } : null;
}

/** Never left out: a yes that names a page counts only when Wake saw it. */
function asPage(v: unknown): Answer["picture"] {
  if (v === null) return null;
  const one = exactly(v, ["path", "signedIn"]);
  if (!one || typeof one.signedIn !== "boolean" || typeof one.path !== "string") return "unread";
  // A place on the page isn't sent, and the page is the same; a route after the # is another page.
  const [path = "", ...rest] = one.path.split("#");
  const route = isRoute(`#${rest.join("#")}`);
  return !route && isStagingPath(path) ? { path, signedIn: one.signedIn } : "unread";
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
  const one = exactly(raw, ["commit", "verdict", "reason", "test", "request", "picture"]);
  if (!one || one.commit !== commit || !isSaid(one.reason)) return null;
  const why = one.reason.trim();
  const test = one.test === null ? null : asTest(one.test);
  const looks = { request: asRequest(one.request), picture: asPage(one.picture) };
  // A no needs its reason alone: it ships nothing.
  if (one.verdict === "no") return { pass: false, why, test, ...looks };
  return one.verdict === "yes" && test ? { pass: true, why, test, ...looks } : null;
}

const MAX_REASON = 300;
/** Why the page a yes named wasn't looked at, where that is no fault of anybody's and the yes stands. */
export type Unlooked = "not yet" | "not allowed";
const UNLOOKED: Record<Unlooked, string> = {
  "not yet": "Not looked at on staging: it doesn't run this fix yet. ",
  "not allowed": "No page was looked at: pictures aren't allowed on that staging address. ",
};

/** What Wake says before the checker's words when it has no proof, or one against the yes. */
const MAX_UNPROVED = 110;

/**
 * `yes <commit> evidence=none: …` or the same with no, on one line of at most
 * 300 characters. `unproved` is why Wake has no proof of a yes, and `unlooked`
 * why nobody looked at the page it named. That there is a proof is never said here: an agent could write that sentence too, and only
 * `wake:prove` counts.
 */
export function answerReason(
  answer: Answer,
  commit: string,
  folders: readonly string[],
  { unproved, unlooked }: { unproved?: string | undefined; unlooked?: Unlooked | undefined } = {},
): string {
  const named = answer.pass && answer.test ? `The test is ${titleOf(answer.test)}. ` : "";
  const first = unproved ? `No proof: ${unproved.slice(0, MAX_UNPROVED).trimEnd()}. ` : "";
  const staging = unlooked ? UNLOOKED[unlooked] : "";
  let told = `${first}${staging}${named}${answer.why}`
    // An app takes no invisible character in an answer.
    .replace(/\p{Cf}/gu, "")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
  // The reason goes to the app, and this machine's folders and secrets don't.
  for (const folder of folders) {
    told = told.replaceAll(`${folder}/`, "").replaceAll(folder, "the worktree");
  }
  // Before the cut: half a secret no longer looks like one.
  const said = scrubLine(told, [], told.length + MAX_REASON);
  return `${answer.pass ? "yes" : "no"} ${commit} evidence=none: ${said}`.slice(0, MAX_REASON);
}

/** Why a check that named a page as evidence has no answer: Wake couldn't see it. */
export const unseenReason = (path: string, why: string): string =>
  scrubLine(
    `No answer: the check named a page on staging, and Wake couldn't see it: ${why}. The page is ${path}.`,
    [],
    MAX_REASON,
  );

/** The same where nobody can tell which page it means. */
export const UNREAD_PAGE =
  "No answer: the check named a page on staging, but not as a path that Wake can open, such as /orders.";

/** The answer whole, for this machine's log. */
export function answerLine(answer: Answer): string {
  const test = answer.test ? `; names ${titleOf(answer.test)}` : "";
  return `answered ${answer.pass ? "yes" : "no"}, its own word: ${answer.why}${test}`;
}

export const NO_ANSWER = "The check ended without a clear yes or no, so it counts as neither.";
