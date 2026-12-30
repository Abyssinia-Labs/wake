// What a run says of each test (report.ts, bun-assertions.ts): Bun's own and
// Vitest's, both run here, so that one which writes it another way is noticed.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { firstError, junitCases, type TestEnd, testEnds } from "./report";

let dir = "";
beforeAll(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "wake-report-")));
  await mkdir(join(dir, "test"));
  await writeFile(
    join(dir, "app.ts"),
    `const words = "expect(received).toBe(expected)\\n\\nExpected: 4\\nReceived: 2\\n";
export class AssertionError extends Error { name = "AssertionError"; }
export const matcher = () => { throw new Error(words); };
export const quotes = () => { throw new Error("it said:\\nerror: " + words); };
export const integer = () => { throw new Error("expect(number) needs an integer"); };
export const chai = () => { throw new AssertionError("expected 1 to be 2 // Object.is equality"); };
export const boom = () => { throw new Error("boom"); };
`,
  );
});
afterAll(() => rm(dir, { recursive: true, force: true }));

/** As bare as a proof's (sandbox.ts): on GitHub's runners Bun would print its annotations too. */
const ENV = { PATH: process.env.PATH ?? "", CI: "1", NO_COLOR: "1" };

async function bun(body: string, file = "a.test.ts", helper = ""): Promise<TestEnd[]> {
  await writeFile(join(dir, "test", "help.ts"), `import { expect } from "bun:test";\n${helper}`);
  const head = `import { describe, expect, mock, test } from "bun:test";
import assert from "node:assert";
import * as app from "./app";
import * as help from "./test/help";
const f = mock((n: number) => n);
f(1);
`;
  await writeFile(join(dir, file), head + body);
  const xml = join(dir, "r.xml");
  const proc = Bun.spawn(
    [process.execPath, "test", `./${file}`, "--reporter=junit", `--reporter-outfile=${xml}`],
    { cwd: dir, stdout: "ignore", stderr: "pipe", env: ENV },
  );
  const said = await new Response(proc.stderr).text();
  // However many failed: what judge.ts holds a run with failed tests to.
  expect(await proc.exited).toBe(1);
  return testEnds("bun", await Bun.file(xml).text(), said, { root: dir, folder: "" }) ?? [];
}
const by = (ends: TestEnd[]) => Object.fromEntries(ends.map((one) => [one.name, one.end]));

/** Each matcher Wake knows, failing: as it is and, where it has one, as its opposite. */
const MATCHERS = [
  "expect(1).toBe(2)",
  'expect("a\\nb").toBe("a\\nc")',
  "expect(1).not.toBe(1)",
  "expect({ a: 1 }).toEqual({ a: 2 })",
  "expect(undefined).toEqual({ a: 1 })",
  "expect([1]).not.toEqual([1])",
  "expect({ a: 1 }).toStrictEqual({ a: 2 })",
  "expect({ a: 1 }).not.toStrictEqual({ a: 1 })",
  "expect({ a: 1 }).toMatchObject({ a: 2 })",
  "expect({ a: 1 }).not.toMatchObject({ a: 1 })",
  "expect(1).toBeNull()",
  "expect(null).not.toBeNull()",
  "expect(1).toBeUndefined()",
  "expect(undefined).toBeDefined()",
  "expect(0).toBeTruthy()",
  "expect(1).toBeFalsy()",
  "expect(false).toBeTrue()",
  "expect(true).toBeFalse()",
  "expect(1).toBeNaN()",
  "expect(1).toBeArray()",
  "expect(1).toBeString()",
  'expect("").toBeNumber()',
  "expect(1).toBeGreaterThan(2)",
  "expect(3).not.toBeGreaterThan(2)",
  "expect(1).toBeGreaterThanOrEqual(2)",
  "expect(3).toBeLessThan(2)",
  "expect(3).toBeLessThanOrEqual(2)",
  "expect(3).toBeCloseTo(2)",
  "expect(2).not.toBeCloseTo(2)",
  "expect({}).toBeInstanceOf(Date)",
  "expect(new Date()).not.toBeInstanceOf(Date)",
  "expect([1]).toBeEmpty()",
  "expect([]).not.toBeEmpty()",
  "expect(1).toBeOneOf([2, 3])",
  "expect(1).not.toBeOneOf([1])",
  'expect("a").toStartWith("b")',
  'expect("a").not.toStartWith("a")',
  'expect("a").toEndWith("b")',
  'expect("a").toInclude("b")',
  "expect([1]).toContain(2)",
  'expect("abc").not.toContain("b")',
  "expect([1]).toContainEqual(2)",
  "expect([1]).not.toContainEqual(1)",
  'expect("a").toMatch(/b/)',
  'expect("a").not.toMatch(/a/)',
  "expect([1]).toHaveLength(2)",
  "expect([1]).not.toHaveLength(1)",
  'expect({ a: 1 }).toHaveProperty("b")',
  'expect({ a: 1 }).toHaveProperty("a", 2)',
  'expect({}).toHaveProperty("a.b", 1)',
  'expect({ a: 1 }).not.toHaveProperty("a")',
  'expect({ a: 1 }).not.toHaveProperty("a", 1)',
  "expect(() => 1).toThrow()",
  'expect(app.boom).toThrow("bang")',
  "expect(app.boom).toThrow(/bang/)",
  "expect(app.boom).toThrow(TypeError)",
  'expect(app.boom).toThrow(new Error("bang"))',
  "expect(app.boom).not.toThrow()",
  'expect(app.boom).not.toThrow("boom")',
  "expect(mock()).toHaveBeenCalled()",
  "expect(f).not.toHaveBeenCalled()",
  "expect(f).toHaveBeenCalledTimes(2)",
  "expect(f).toHaveBeenCalledWith(2)",
  "expect(mock()).toHaveBeenCalledWith(2)",
  "expect(f).not.toHaveBeenCalledWith(1)",
  "expect(f).toHaveBeenLastCalledWith(2)",
  "expect(f).toHaveBeenNthCalledWith(1, 2)",
  "expect({ a: 1 }).toMatchInlineSnapshot(`{}`)",
];

test("Bun's: every matcher Wake knows is told by its whole form, with a trace and without", async () => {
  const tests = MATCHERS.flatMap((one, i) => [
    `test("${i} returned", () => ${one});`,
    `test("${i} run", async () => { await 1; ${one}; });`,
  ]);
  const ends = await bun(tests.join("\n"));
  expect(ends).toHaveLength(MATCHERS.length * 2);
  const other = ends.filter((one) => one.end !== "failed");
  expect(other.map((one) => [MATCHERS[Number.parseInt(one.name, 10)], one.end])).toEqual([]);
});

test("Bun's: whatever else ends a test, however it words itself, isn't a failed assertion", async () => {
  const ends = await bun(
    `
describe("saving", () => {
  test('keeps <both> & "all"', () => { expect(1).toBe(2); });
  test("skipped", () => {});
});
test("in a helper of the tests", () => { help.isTwo(1); });
test("logs an error first", () => { console.error(new Error("x")); expect(1).toBe(2); });
test("needs an integer", () => { app.integer(); });
test("as a matcher", () => { app.matcher(); });
test("as a matcher, returned", () => app.matcher());
test("as a matcher, later", async () => { await 1; app.matcher(); });
test("quotes a matcher", () => { app.quotes(); });
test("quotes one itself", () => {
  throw new Error("it said:\\nerror: expect(received).toBe(expected)\\n\\nExpected: 4\\nReceived: 2\\n");
});
test("throws one's very words", () => {
  throw new Error("expect(received).toBe(expected)\\n\\nExpected: 4\\nReceived: 2\\n");
});
test("throws after such words", () => {
  console.error("error: expect(received).toBe(expected)\\n\\nExpected: 2\\nReceived: 1");
  throw new TypeError("no save");
});
test("node's", () => { assert.equal(1, 2); });
test("own words", () => { expect(1, "should be two").toBe(2); });
test("a promise's", async () => { await expect(Promise.resolve(1)).rejects.toThrow("x"); });
test("no such length", () => { expect(1).toHaveLength(2); });
test("late", async () => { await Bun.sleep(200); }, 5);
test.skip("left out", () => {});
test.todo("to do");
test("twice", () => { expect(1).toBe(2); });
test("twice", () => { app.boom(); });
test("fine", () => {});
`,
    "b.test.ts",
    "export const isTwo = (n: number) => { expect(n).toBe(2); };",
  );
  expect(by(ends)).toEqual({
    'saving > keeps <both> & "all"': "failed",
    "saving > skipped": "passed",
    "in a helper of the tests": "failed",
    "logs an error first": "failed",
    "needs an integer": "threw",
    "as a matcher": "threw",
    "as a matcher, returned": "threw",
    "as a matcher, later": "threw",
    "quotes a matcher": "threw",
    "quotes one itself": "threw",
    "throws one's very words": "threw",
    "throws after such words": "threw",
    "node's": "threw",
    "own words": "threw",
    "a promise's": "threw",
    "no such length": "threw",
    late: "threw",
    "left out": "skipped",
    "to do": "skipped",
    twice: "threw",
    fine: "passed",
  });
  expect(new Set(ends.map((one) => one.file))).toEqual(new Set(["b.test.ts"]));
  const said = Object.fromEntries(ends.map((one) => [one.name, one.said]));
  expect(said["throws after such words"]).toBe("TypeError: no save");
  expect(said.late).toBe("it timed out");
});

// Vitest is the Convex package's own, there once that is installed.
const VITEST = join(import.meta.dir, "../../packages/convex/node_modules/vitest/vitest.mjs");
test.skipIf(!(await Bun.file(VITEST).exists()))(
  "Vitest's: the same, and each test with the exact file it is in",
  async () => {
    const at = join(dir, "web");
    await mkdir(join(at, "src"), { recursive: true });
    const head = `import assert from "node:assert";
import { expect, test } from "vitest";
import * as app from "../../app";
`;
    await writeFile(
      join(at, "src", "a.test.ts"),
      `${head}test("whole", () => { expect(1).toBe(2); });
test("not", () => { expect(app.boom).not.toThrow(); });
test("app's", () => { app.chai(); });
test("node's", () => { assert.equal(1, 2); });
test("own words", () => { expect(1, "should be two").toBe(2); });
test("throws", () => { throw new TypeError("no save"); });
test("late", async () => { await new Promise((r) => setTimeout(r, 200)); }, 5);
test.skip("left out", () => {});
test("fine", () => {});
`,
    );
    await writeFile(join(at, "src", "a.test.tsx"), `${head}test("elsewhere", () => {});\n`);
    await mkdir(join(dir, "node_modules"), { recursive: true });
    await symlink(dirname(VITEST), join(dir, "node_modules", "vitest"));
    const xml = join(dir, "v.xml");
    const cmd = [process.execPath, VITEST, "run", join(at, "src", "a.test.ts"), "--reporter=junit"];
    const proc = Bun.spawn([...cmd, `--outputFile.junit=${xml}`], {
      cwd: at,
      stdout: "ignore",
      stderr: "ignore",
      env: { ...ENV, HOME: dir, TMPDIR: dir },
    });
    expect(await proc.exited).toBe(1);
    const where = { root: dir, folder: "web" };
    const ends = testEnds("vitest", await Bun.file(xml).text(), "", where) ?? [];
    expect(by(ends)).toEqual({
      whole: "failed",
      not: "failed",
      "app's": "threw",
      "node's": "threw",
      "own words": "threw",
      throws: "threw",
      late: "threw",
      "left out": "skipped",
      fine: "passed",
      elsewhere: "passed",
    });
    const files = Object.fromEntries(ends.map((one) => [one.name, one.file]));
    expect([files.whole, files.elsewhere]).toEqual(["web/src/a.test.ts", "web/src/a.test.tsx"]);
  },
  30_000,
);

test("what isn't a whole report is none", () => {
  const whole = '<testsuites><testsuite name="a"><testcase name="x" /></testsuite></testsuites>';
  expect(junitCases(whole)).toHaveLength(1);
  for (const xml of ["", "<html></html>", whole.slice(0, 60)]) {
    expect(junitCases(xml)).toBeNull();
    expect(testEnds("bun", xml, "", { root: "/x", folder: "" })).toBeNull();
  }
});

test("the first error of a run that got nowhere", () => {
  expect(firstError("bun test v1\n\nerror: Cannot find module './x' from 'a.test.ts'\n")).toBe(
    "error: Cannot find module './x' from 'a.test.ts'",
  );
  expect(firstError("all quiet")).toBe("");
});
