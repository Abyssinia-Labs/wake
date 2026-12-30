// How a check ends (WAK-32): a yes or a no for one commit, read from the
// last thing the checking agent said and sent to the app in `wake:finish`'s
// reason, in a form a program can read (the spec's "Incidents"). Anything
// short of one clear answer for that very commit is no answer, and the
// check failed: silence must never pass for a yes.

/** The line a check must end with, as its rules spell it (incident-rules.ts). */
export const VERDICT_FORM = "VERDICT: yes <commit>: <why, in one sentence>";
const LINE = /^VERDICT:\s*(yes|no)\s+([0-9a-f]{40}|[0-9a-f]{64})(?:\s*[:.,–—-]\s*(.*))?$/i;
const MAX_REASON = 300;

export type Verdict = { pass: boolean; why: string };

/** The verdict `said` ends with, for `commit`; null when it has none, two, or one for another commit. */
export function readVerdict(said: string | undefined, commit: string): Verdict | null {
  const lines = (said ?? "")
    .split("\n")
    // Bold or code around the line is still the line.
    .map((line) => line.replace(/[*`]/g, "").trim())
    .filter((line) => line !== "");
  if (lines.filter((line) => /^VERDICT:/i.test(line)).length !== 1) return null;
  const match = lines.at(-1)?.match(LINE);
  if (!match || match[2]?.toLowerCase() !== commit) return null;
  return { pass: match[1]?.toLowerCase() === "yes", why: (match[3] ?? "").trim() };
}

/** `yes <commit>: why` or `no <commit>: why`, within the reason's 300 characters. */
export function verdictReason(verdict: Verdict, commit: string, folder: string): string {
  // The reason goes to the app, and this machine's folders don't.
  const why = verdict.why.replaceAll(`${folder}/`, "").replaceAll(folder, "the worktree");
  const head = `${verdict.pass ? "yes" : "no"} ${commit}`;
  return (why ? `${head}: ${why}` : head).slice(0, MAX_REASON);
}

export const NO_VERDICT =
  "The check ended without a clear yes or no for its commit, so it counts as neither.";
