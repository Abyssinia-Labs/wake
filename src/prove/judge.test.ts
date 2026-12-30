// What counts as evidence, and what as neither (judge.ts).
import { describe, expect, test } from "bun:test";
import { type FileRun, type Judged, judge, weakened } from "./judge";
import type { NamedTest } from "./named-test";
import type { TestEnd } from "./report";

const named: NamedTest = { file: "a.test.ts", name: "saves twice" };
const whole: NamedTest = { file: "a.test.ts", name: null };
const one = (name: string, end: TestEnd["end"], said = ""): TestEnd => ({ name, end, said });
const ran = (...tests: TestEnd[]): FileRun => ({
  tests,
  exit: tests.some((t) => t.end === "failed" || t.end === "threw") ? 1 : 0,
});
const thrice = (run: FileRun): FileRun[] => [run, run, run];
const fails = ran(one("saves twice", "failed"), one("other", "passed"));
const passes = ran(one("saves twice", "passed"), one("other", "passed"));
const why = (judged: Judged): string => ("unclear" in judged ? judged.unclear : "");

describe("a named test", () => {
  test("that fails each time without the fix and passes each time with it shows it", () => {
    const shown = { before: "failed", after: "passed" } as const;
    expect(judge(named, thrice(fails), thrice(passes))).toEqual(shown);
    expect(judge(whole, thrice(fails), thrice(passes))).toEqual(shown);
    // By its own name alone, inside a group.
    const inGroup = (end: "failed" | "passed") => ran(one("saving > saves twice", end));
    expect(judge(named, thrice(inGroup("failed")), thrice(inGroup("passed")))).toEqual(shown);
  });

  test("that ends the same on both says so, and that is against the fix", () => {
    expect(judge(named, thrice(passes), thrice(passes))).toEqual({
      before: "passed",
      after: "passed",
    });
    expect(judge(named, thrice(fails), thrice(fails))).toEqual({
      before: "failed",
      after: "failed",
    });
  });

  test("that failed for another reason than an assertion is neither", () => {
    const threw = ran(one("saves twice", "threw", "TypeError: save is not a function"));
    expect(why(judge(named, thrice(threw), thrice(passes)))).toBe(
      "Without the fix, it ended without an assertion that failed: TypeError: save is not a function",
    );
    const broken: FileRun = { broken: "error: Cannot find module './save'" };
    expect(why(judge(named, thrice(broken), thrice(passes)))).toContain("it couldn't run: error:");
  });

  test("that ends now this way and now that, on either side, is neither", () => {
    expect(why(judge(named, [fails, passes, fails], thrice(passes)))).toContain(
      "Without the fix, it doesn't end the same way",
    );
    expect(why(judge(named, thrice(fails), [passes, passes, fails]))).toContain("With the fix, it");
  });

  test("that is missing, skipped, doubled or not explained by the exit is neither", () => {
    const cases: [FileRun, string][] = [
      [ran(one("another", "passed")), 'no test called "saves twice"'],
      [ran(one("a > saves twice", "passed"), one("b > saves twice", "passed")), "more than one"],
      [ran(one("saves twice", "skipped"), one("other", "passed")), "skipped"],
      [ran(one("saves twice", "skipped")), "no test in it ran"],
      [{ tests: [one("saves twice", "passed")], exit: 1 }, "ended with 1"],
      [{ tests: [one("saves twice", "failed")], exit: 0 }, "ended with 0"],
    ];
    for (const [run, said] of cases) {
      expect(why(judge(named, thrice(fails), thrice(run)))).toContain(said);
    }
    expect(why(judge(named, [], []))).toContain("never ran");
  });

  test("passes only with everything beside it", () => {
    const beside = ran(one("saves twice", "passed"), one("other", "failed"));
    expect(judge(named, thrice(fails), thrice(beside))).toEqual({
      before: "failed",
      after: "failed",
    });
  });
});

test("of a whole file, what failed has to be there and pass, not be renamed or gone", () => {
  const without = ran(one("other", "passed"));
  expect(why(judge(whole, thrice(fails), thrice(without)))).toContain("not every test that failed");
});

describe("a fix that changed the tests from before", () => {
  const less = /tests that were in it before don't pass with the fix/;
  test("took nothing away when the named file as it was passes with it", () => {
    expect(weakened("a.test.ts", { named: true, after: passes })).toBeNull();
    expect(weakened("a.test.ts", { named: true, after: fails })).toMatch(less);
    expect(weakened("a.test.ts", { named: true, after: { broken: "x" } })).toMatch(less);
  });

  test("of another file, only what passed before has to pass still", () => {
    const at = (before: FileRun, after: FileRun) =>
      weakened("b.test.ts", { named: false, before, after });
    expect(at(passes, passes)).toBeNull();
    expect(at(passes, fails)).toMatch(less);
    expect(at(passes, { broken: "x" })).toMatch(less);
    // Red before the fix already, or not running at all: it held nothing.
    expect(at(fails, fails)).toBeNull();
    expect(at({ broken: "x" }, fails)).toBeNull();
  });
});
