// What the six runs of a check's test add up to. A proof is about one test:
// that name, in that very file, is there exactly once in every run and ran
// each time, fails on an assertion each time on the version that broke, and
// passes each time on the fix. Anything Wake can't be sure of is no proof
// either way, with a reason; pure, so each case is tested without a run.
import type { NamedTest } from "./named-test";
import type { TestEnd } from "./report";

/** One run: what became of each test, or why it never got to them. */
export type FileRun = { tests: TestEnd[]; exit: number } | { broken: string };

/** How the named test ended in one run. */
type Ended = { end: "passed" | "failed" } | { unclear: string };

export type Judged =
  | { before: "passed" | "failed"; after: "passed" | "failed" }
  | { unclear: string };

// Nothing is cut here: what a cut goes through could be half a secret (prove.ts scrubs first).
const because = (said: string): string => (said ? `: ${said}` : "");
/** What a run says when it can't find a module: Node's words, Vite's and Bun's. */
const MISSING =
  /(?:Cannot find (?:module|package)|Failed to (?:load url|resolve import)) ["']?([^\s"']+)/;

/** What Bun and Vitest both exit with when a test failed; 137 and the like are somebody else's doing. */
const TESTS_FAILED = 1;

/** How the named test ended in a run. What the runner exits with has to follow from its tests, of any file. */
export function endOf(run: FileRun, test: NamedTest): Ended {
  if ("broken" in run) {
    const gone = run.broken.match(MISSING)?.[1];
    return {
      unclear: gone
        ? `${gone} is missing, which the test needs: put it in the test file`
        : `it couldn't run${because(run.broken)}`,
    };
  }
  const bad = run.tests.some((one) => one.end === "failed" || one.end === "threw");
  // Anything else is a file that didn't load, a failure outside every test, or a run that was ended.
  if (run.exit !== (bad ? TESTS_FAILED : 0)) {
    return { unclear: `it ended with ${run.exit}, which its tests don't explain` };
  }
  const [asked, ...more] = run.tests.filter(
    (one) => one.file === test.file && one.name === test.name,
  );
  if (!asked) return { unclear: `the file has no test called "${test.name}"` };
  if (more.length > 0) {
    return { unclear: `the file has more than one test called "${test.name}"` };
  }
  if (asked.end === "skipped") return { unclear: "it was skipped" };
  return asked.end === "threw"
    ? { unclear: `it ended without an assertion that Wake knows${because(asked.said)}` }
    : { end: asked.end };
}

/** The same end each time, or why not. */
function steady(runs: readonly FileRun[], test: NamedTest, where: string): Ended {
  const ends = runs.map((run) => endOf(run, test));
  const [first] = ends;
  if (!first) return { unclear: "it never ran" };
  for (const one of ends) {
    if ("unclear" in one) return { unclear: `${where}, ${one.unclear}` };
    if ("end" in first && one.end !== first.end) {
      return { unclear: `${where}, it doesn't end the same way each time` };
    }
  }
  return first;
}

/** What the runs on the version that broke (`before`) and on the fix (`after`) add up to. */
export function judge(
  test: NamedTest,
  before: readonly FileRun[],
  after: readonly FileRun[],
): Judged {
  const broke = steady(before, test, "Without the fix");
  if ("unclear" in broke) return broke;
  const fixed = steady(after, test, "With the fix");
  if ("unclear" in fixed) return fixed;
  return { before: broke.end, after: fixed.end };
}
