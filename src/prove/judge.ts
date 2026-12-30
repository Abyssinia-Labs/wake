// What the runs of a check's test add up to. Evidence needs all of it: the
// test fails on an assertion each time on the version that broke, and passes
// each time on the fix. Anything Wake can't be sure of is no proof either
// way, with a reason; pure, so each case is tested without a run.
import type { NamedTest } from "./named-test";
import type { TestEnd } from "./report";

/** One run of the file: what became of each test, or why it never got to them. */
export type FileRun = { tests: TestEnd[]; exit: number } | { broken: string };

/** How the named test ended in one run. */
type Ended = { end: "passed" | "failed"; names: string[] } | { unclear: string };

export type Judged =
  | { before: "passed" | "failed"; after: "passed" | "failed" }
  | { unclear: string };

/** The one test `name` means: all of its name, or its end after the groups it is in. */
function pick(tests: readonly TestEnd[], name: string): TestEnd[] {
  const whole = tests.filter((one) => one.name === name);
  if (whole.length > 0) return whole;
  return tests.filter((one) => one.name.endsWith(` > ${name}`));
}

const quoted = (text: string): string => `"${text.length > 60 ? `${text.slice(0, 59)}…` : text}"`;
const because = (said: string): string => (said ? `: ${said.slice(0, 120)}` : "");

/** How the test ended in a run; `whole` asks that nothing else in the file failed either. */
export function endOf(run: FileRun, test: NamedTest, whole: boolean): Ended {
  if ("broken" in run) return { unclear: `it couldn't run${because(run.broken)}` };
  const bad = run.tests.filter((one) => one.end === "failed" || one.end === "threw");
  // A file that didn't load, or a failure outside every test.
  if ((run.exit === 0) !== (bad.length === 0)) {
    return { unclear: `it ended with ${run.exit}, which its tests don't explain` };
  }
  const ran = run.tests.filter((one) => one.end !== "skipped");
  if (ran.length === 0) return { unclear: "no test in it ran" };
  const asked = test.name === null ? ran : pick(run.tests, test.name);
  if (asked.length === 0) return { unclear: `it has no test called ${quoted(test.name ?? "")}` };
  if (test.name !== null && asked.length > 1) {
    return { unclear: `it has more than one test called ${quoted(test.name)}` };
  }
  if (asked.some((one) => one.end === "skipped")) return { unclear: "it was skipped" };
  const threw = (whole ? bad : asked).find((one) => one.end === "threw");
  if (threw) {
    return { unclear: `it ended without an assertion that failed${because(threw.said)}` };
  }
  const failed = (whole ? bad : asked).filter((one) => one.end === "failed");
  return failed.length > 0
    ? { end: "failed", names: failed.map((one) => one.name) }
    : { end: "passed", names: asked.map((one) => one.name) };
}

const without = "Without the fix";
const withFix = "With the fix";

/** The same end each time, or why not. */
function steady(ends: readonly Ended[], where: string): Ended {
  const [first] = ends;
  if (!first) return { unclear: "it never ran" };
  for (const one of ends) {
    if ("unclear" in one) return { unclear: `${where}, ${one.unclear}` };
  }
  const as = (one: Ended): string =>
    "end" in one ? JSON.stringify([one.end, one.names.toSorted()]) : "";
  return ends.every((one) => as(one) === as(first))
    ? first
    : { unclear: `${where}, it doesn't end the same way each time` };
}

/** What the runs on the version that broke (`before`) and on the fix (`after`) add up to. */
export function judge(
  test: NamedTest,
  before: readonly FileRun[],
  after: readonly FileRun[],
): Judged {
  // On the fix the whole file has to pass: a test beside it that fails is the fix's doing, or unknown.
  const fixed = steady(
    after.map((run) => endOf(run, test, true)),
    withFix,
  );
  const broke = steady(
    before.map((run) => endOf(run, test, false)),
    without,
  );
  if ("unclear" in broke) return broke;
  if ("unclear" in fixed) return fixed;
  // Those that failed are among those that now pass: not gone, renamed or skipped.
  if (fixed.end === "passed" && !broke.names.every((name) => fixed.names.includes(name))) {
    return { unclear: `${withFix}, not every test that failed before is there` };
  }
  return { before: broke.end, after: fixed.end };
}

/**
 * Whether the fix changed what its tests held before: an earlier version of
 * the named file, or a test file beside it, run on the fix. The named one has
 * to pass whole, or the fix only made the test ask for less. Of any other,
 * what passed on the version that broke still has to.
 */
export function weakened(
  file: string,
  o: { named: boolean; before?: FileRun; after: FileRun },
): string | null {
  const less = `The fix changed ${file}, and the tests that were in it before don't pass with the fix`;
  if (o.named) {
    if ("broken" in o.after) return less;
    return o.after.exit === 0 && o.after.tests.some((one) => one.end === "passed") ? null : less;
  }
  // One that didn't run before the fix, or was red already, holds nothing.
  if (!o.before || "broken" in o.before) return null;
  const held = o.before.tests.filter((one) => one.end === "passed").map((one) => one.name);
  if (held.length === 0) return null;
  if ("broken" in o.after) return less;
  const still = new Set(o.after.tests.filter((one) => one.end === "passed").map((one) => one.name));
  return held.every((name) => still.has(name)) ? null : less;
}
