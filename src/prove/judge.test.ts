// What counts as evidence, and what as neither (judge.ts).
import { describe, expect, test } from "bun:test";
import { type FileRun, type Judged, judge } from "./judge";
import type { NamedTest } from "./named-test";
import type { TestEnd } from "./report";

const file = "src/a.test.ts";
const named: NamedTest = { file, name: "saving > saves twice" };
const one = (name: string, end: TestEnd["end"], said = "", from = file): TestEnd => ({
  file: from,
  name,
  end,
  said,
});
const ran = (...tests: TestEnd[]): FileRun => ({
  tests,
  exit: tests.some((t) => t.end === "failed" || t.end === "threw") ? 1 : 0,
});
const thrice = (run: FileRun): FileRun[] => [run, run, run];
const fails = ran(one(named.name, "failed"), one("other", "passed"));
const passes = ran(one(named.name, "passed"), one("other", "passed"));
const why = (judged: Judged): string => ("unclear" in judged ? judged.unclear : "");

describe("a named test", () => {
  test("that fails each time without the fix and passes each time with it shows it", () => {
    const shown = { before: "failed", after: "passed" } as const;
    expect(judge(named, thrice(fails), thrice(passes))).toEqual(shown);
    // Only this test is judged: the project's own checks run the rest.
    const beside = ran(one(named.name, "passed"), one("other", "failed"));
    expect(judge(named, thrice(fails), thrice(beside))).toEqual(shown);
  });

  test("that ends the same on both says so, and that is against the fix", () => {
    for (const [run, end] of [
      [passes, "passed"],
      [fails, "failed"],
    ] as const) {
      expect(judge(named, thrice(run), thrice(run))).toEqual({ before: end, after: end });
    }
  });

  test("that failed for another reason than an assertion is neither", () => {
    const threw = ran(one(named.name, "threw", "TypeError: save is not a function"));
    expect(why(judge(named, thrice(threw), thrice(passes)))).toBe(
      "Without the fix, it ended without an assertion that Wake knows: TypeError: save is not a function",
    );
    const broken: FileRun = { broken: "error: Unexpected end of file" };
    expect(why(judge(named, thrice(broken), thrice(passes)))).toContain("it couldn't run: error:");
  });

  test("that can't run for want of a file names it, however the runner says so", () => {
    for (const said of [
      "error: Cannot find module './helper' from 'src/a.test.ts'",
      "Cannot find module './helper' imported from src/a.test.ts",
      'Failed to resolve import "./helper" from "src/a.test.ts". Does the file exist?',
    ]) {
      expect(why(judge(named, thrice({ broken: said }), thrice(passes)))).toBe(
        "Without the fix, ./helper is missing, which the test needs: put it in the test file",
      );
    }
  });

  test("that ends now this way and now that, on either side, is neither", () => {
    expect(why(judge(named, [fails, passes, fails], thrice(passes)))).toContain(
      "Without the fix, it doesn't end the same way",
    );
    expect(why(judge(named, thrice(fails), [passes, passes, fails]))).toContain("With the fix, it");
  });

  test("that isn't there exactly once and run, in every one of the six, is neither", () => {
    const cases: [FileRun, string][] = [
      [ran(one("another", "passed")), 'no test called "saving > saves twice"'],
      // By its own name alone, or with something before it: another test.
      [ran(one("saves twice", "passed")), "no test called"],
      [ran(one("a > saving > saves twice", "passed")), "no test called"],
      // The same name in the file beside it.
      [ran(one("x", "passed"), one(named.name, "passed", "", "src/a.test.tsx")), "no test called"],
      [ran(one(named.name, "passed"), one(named.name, "passed")), "more than one"],
      [ran(one(named.name, "skipped"), one(named.name, "passed")), "more than one"],
      [ran(one(named.name, "skipped"), one("other", "passed")), "it was skipped"],
      [{ tests: [one(named.name, "passed")], exit: 1 }, "ended with 1"],
      [{ tests: [one(named.name, "failed")], exit: 0 }, "ended with 0"],
      // Neither runner's own word for a failed test: ended from outside, or out of memory.
      [{ tests: [one(named.name, "failed")], exit: 137 }, "ended with 137"],
      [{ tests: [one(named.name, "failed")], exit: 143 }, "ended with 143"],
      [{ tests: [one(named.name, "failed")], exit: 2 }, "ended with 2"],
      [{ tests: [one(named.name, "passed")], exit: 137 }, "ended with 137"],
    ];
    for (const [run, said] of cases) {
      for (let i = 0; i < 3; i += 1) {
        const with1 = (good: FileRun) => thrice(good).with(i, run);
        expect(why(judge(named, thrice(fails), with1(passes)))).toContain(said);
        expect(why(judge(named, with1(fails), thrice(passes)))).toContain(said);
      }
    }
    expect(why(judge(named, [], []))).toContain("never ran");
  });
});
