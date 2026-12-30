// What a run says of each test (report.ts): Bun's own, run here so that a
// Bun which writes it another way is noticed, and Vitest's as it writes it.
import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { firstError, junitCases, testEnds } from "./report";

const SAMPLE = `
import { describe, expect, test } from "bun:test";
import assert from "node:assert";
describe("saving", () => {
  test('keeps <both> & "all"', () => { expect(1).toBe(2); });
  test("node", () => { assert.equal(1, 2); });
  test("rejects", async () => { await expect(Promise.resolve(1)).rejects.toThrow("x"); });
  test("not to throw", () => { expect(() => { throw new Error("boom"); }).not.toThrow(); });
  test("own words", () => { expect(1, "should be two").toBe(2); });
  test("throws", () => { throw new TypeError("no save"); });
  test("throws after such words", () => {
    console.error("error: expect(received).toBe(expected)\\n\\nExpected: 2\\nReceived: 1");
    throw new TypeError("no save");
  });
  test("late", async () => { await Bun.sleep(200); }, 5);
  test.skip("skipped", () => {});
  test("fine", () => {});
});
`;

/** As bare as a proof's (sandbox.ts): on GitHub's runners Bun would print its annotations too. */
const ENV = { PATH: process.env.PATH ?? "", CI: "1", NO_COLOR: "1" };

test("Bun's: a failed assertion is told from any other end", async () => {
  const dir = await mkdtemp(join(tmpdir(), "wake-report-"));
  try {
    await writeFile(join(dir, "a.test.ts"), SAMPLE);
    const xml = join(dir, "r.xml");
    const proc = Bun.spawn(
      [process.execPath, "test", "./a.test.ts", "--reporter=junit", `--reporter-outfile=${xml}`],
      { cwd: dir, stdout: "ignore", stderr: "pipe", env: ENV },
    );
    const said = await new Response(proc.stderr).text();
    const ends = testEnds("bun", await Bun.file(xml).text(), said) ?? [];
    expect(ends.map((one) => [one.name.replace("saving > ", ""), one.end])).toEqual([
      ['keeps <both> & "all"', "failed"],
      ["node", "failed"],
      ["rejects", "failed"],
      ["not to throw", "failed"],
      ["own words", "failed"],
      ["throws", "threw"],
      ["throws after such words", "threw"],
      ["late", "threw"],
      ["skipped", "skipped"],
      ["fine", "passed"],
    ]);
    expect(ends[5]?.said).toBe("TypeError: no save");
    expect(ends[7]?.said).toBe("it timed out");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const VITEST = `<?xml version="1.0" encoding="UTF-8" ?>
<testsuites name="vitest tests" tests="5" failures="3" errors="0" time="0.01">
    <testsuite name="src/a.test.ts" tests="5" failures="3" errors="0" skipped="1" time="0.01">
        <testcase classname="src/a.test.ts" name="saving &gt; keeps &quot;all&quot;" time="0.002">
            <failure message="expected 1 to be 2 // Object.is equality" type="AssertionError">
AssertionError: expected 1 to be 2 // Object.is equality
            </failure>
        </testcase>
        <testcase classname="src/a.test.ts" name="saving &gt; throws" time="0.0002">
            <failure message="no save" type="TypeError">
TypeError: no save
            </failure>
        </testcase>
        <testcase classname="src/a.test.ts" name="saving &gt; late" time="0.006">
            <failure message="Test timed out in 5ms.
If this is a long-running test, pass a timeout value as the last argument." type="Error">
Error: Test timed out in 5ms.
            </failure>
        </testcase>
        <testcase classname="src/a.test.ts" name="saving &gt; skipped" time="0">
            <skipped/>
        </testcase>
        <testcase classname="src/a.test.ts" name="saving &gt; fine" time="0.0001">
        </testcase>
    </testsuite>
</testsuites>
`;

test("Vitest's: the same, by the name of each error", () => {
  expect(testEnds("vitest", VITEST, "")).toEqual([
    {
      name: 'saving > keeps "all"',
      end: "failed",
      said: "expected 1 to be 2 // Object.is equality",
    },
    { name: "saving > throws", end: "threw", said: "no save" },
    { name: "saving > late", end: "threw", said: "Test timed out in 5ms." },
    { name: "saving > skipped", end: "skipped", said: "" },
    { name: "saving > fine", end: "passed", said: "" },
  ]);
});

test("what isn't a whole report is none", () => {
  for (const xml of ["", "<html></html>", VITEST.slice(0, 900)]) {
    expect(junitCases(xml)).toBeNull();
    expect(testEnds("bun", xml, "")).toBeNull();
  }
});

test("the first error of a run that got nowhere", () => {
  expect(firstError("bun test v1\n\nerror: Cannot find module './x' from 'a.test.ts'\n")).toBe(
    "error: Cannot find module './x' from 'a.test.ts'",
  );
  expect(firstError("all quiet")).toBe("");
});
