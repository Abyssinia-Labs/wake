// Evidence of a fix, on real git and with real test runs (prove.ts): what
// shows it, what is against it, and all that is neither. The sandbox is
// faked; fence.test.ts has the real one.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { exec, git } from "../exec";
import { madeDesks, rememberDesk } from "../made";
import { clone, dir, live, newHome, paths, REPO, setUp, tearDown, there } from "../test-incident";
import { earlierOf } from "./carry";
import { sweepFolders } from "./places";
import { shows } from "./prove";
import { BROKEN, FIXED, homeThere, made, named, noSandbox, prove, TEST, whyOf } from "./test-prove";

let base = "";
let fix = "";
const OLD_TEST = `import { expect, test } from "bun:test";
import { save } from "./save";
test("is a number", () => expect(typeof save(2)).toBe("number"));
test("adds nothing", () => expect(save(0)).toBe(0));
`;

beforeAll(async () => {
  await setUp();
  base = await made(live, "base", { "src/save.ts": BROKEN, "src/old.test.ts": OLD_TEST });
  fix = await made(base, "fix", { "src/save.ts": FIXED, "src/save.test.ts": TEST });
});
afterAll(tearDown);
beforeEach(async () => {
  newHome();
  await homeThere();
});

const FORGED = "expect(received).toBe(expected)\n\nExpected: 4\nReceived: 2\n";

describe("a proof", () => {
  test("has both commits, what ran, how each ended and its output, and leaves nothing behind", async () => {
    const { start, ran } = noSandbox();
    const proved = await prove(base, fix, { start });
    if ("none" in proved) throw new Error(proved.none);
    const { proof } = proved;
    expect(proof).toMatchObject({
      what: "test",
      name: "src/save.test.ts > saves twice",
      detail: "bun test src/save.test.ts, 3 runs each",
      earlier: { files: [], more: 0 },
      before: { commit: base, result: "failed" },
      after: { commit: fix, result: "passed" },
    });
    expect(shows(proof)).toBe(true);
    expect(proof.before.output).toContain("Expected: 4");
    expect(proof.after.output).toContain("1 pass");
    expect(JSON.stringify(proof)).not.toContain(dir);
    // Three rounds, one version after the other, never by a shell or the test's name.
    expect(ran).toHaveLength(6);
    for (const cmd of ran) {
      expect(cmd.slice(-5, -3)).toEqual(["test", "./src/save.test.ts"]);
      expect(cmd.join(" ")).not.toContain("saves twice");
    }
    expect(await readdir(join(dir, "codex", "wake"))).toEqual([]);
    expect(await madeDesks(paths.desks)).toEqual(["/nowhere"]);
    expect((await git(exec, ["worktree", "list"], clone)).split("\n")).toHaveLength(1);
    expect((await readdir(paths.home)).filter((one) => one.includes("probe"))).toEqual([]);
  });

  test("is made against a yes too: a test that passes without the fix shows that", async () => {
    const empty = await made(base, "empty", {
      "src/save.ts": FIXED,
      "src/save.test.ts": TEST.replace("toBe(4)", "toBeGreaterThan(0)"),
    });
    const proved = await prove(base, empty);
    if ("none" in proved) throw new Error(proved.none);
    expect([proved.proof.before.result, proved.proof.after.result]).toEqual(["passed", "passed"]);
    expect(shows(proved.proof)).toBe(false);
  });

  test("takes the fix's helpers for tests along to the version that broke", async () => {
    const helped = await made(base, "helped", {
      "src/save.ts": FIXED,
      "test/numbers.ts": "export const two = 2;\n",
      "src/save.test.ts": `import { two } from "../test/numbers";\n${TEST.replaceAll("save(2)", "save(two)")}`,
    });
    expect(whyOf(await prove(base, helped))).toBe("a proof");
  });
});

describe("no proof, either way,", () => {
  test("of a test that needs a new file of the fix's: the answer names it", async () => {
    const split = await made(base, "split", {
      "src/save.ts": FIXED,
      "src/helper.ts": "export const two = 2;\n",
      "src/save.test.ts": `import { two } from "./helper";\n${TEST.replace("save(2)", "save(two)")}`,
    });
    expect(whyOf(await prove(base, split))).toBe(
      "Without the fix, ./helper is missing, which the test needs: put it in the test file",
    );
  });

  test("of one that ends on an error without the fix, or isn't there by that name", async () => {
    const named2 = await made(base, "throws", {
      "src/save.ts": `${FIXED}export const again = (): number => 4;\n`,
      "src/save.test.ts":
        'import { expect, test } from "bun:test";\nimport * as all from "./save";\ntest("saves twice", () => expect(all.again()).toBe(4));\n',
    });
    expect(whyOf(await prove(base, named2))).toContain("without an assertion that Wake knows");
    const other = { ...named, name: "saves thrice" };
    expect(whyOf(await prove(base, fix, { test: other }))).toContain('no test called "saves th');
  });

  test("of a file that isn't in the fix, or is a folder", async () => {
    const gone = { file: "src/nowhere.test.ts", name: "x" };
    expect(whyOf(await prove(base, fix, { test: gone }))).toContain("isn't a file in the fix");
    const folder = { file: "src", name: "x" };
    expect(whyOf(await prove(base, fix, { test: folder }))).toContain("isn't a file in the fix");
  });

  test("where the owner set no runner for the test's folder", async () => {
    const { start, ran } = noSandbox();
    const settings = [{ repo: REPO, folder: "packages/web", runner: "vitest" as const }];
    expect(whyOf(await prove(base, fix, { settings, start }))).toContain("no test runner is");
    expect(ran).toEqual([]);
  });

  // The PR 82 review, point 1: an exception that only words itself as an assertion.
  test("of a plain exception, whatever it says", async () => {
    for (const words of ["expect(number) needs an integer", FORGED]) {
      const throws = await made(base, `words-${words.length}`, {
        "src/save.ts": `export const save = (n: number): number => { throw new Error(${JSON.stringify(words)}); };\n`,
      });
      const ok = await made(throws, `ok-${words.length}`, {
        "src/save.ts": FIXED,
        "src/save.test.ts": TEST,
      });
      expect(whyOf(await prove(throws, ok))).toContain("without an assertion that Wake knows");
    }
  });

  // And point 3: the one that failed is skipped now, and another of its name passes.
  test("of a name that is there twice, or a test the fix skips", async () => {
    const other = 'test("saves twice", () => expect(1).toBe(1));\n';
    const twice = await made(base, "twice", {
      "src/save.ts": FIXED,
      "src/save.test.ts": `${TEST.replace("test(", "test.skipIf(save(2) === 4)(")}${other}`,
    });
    expect(whyOf(await prove(base, twice))).toContain('more than one test called "saves twice"');
    const skipped = await made(base, "skipped", {
      "src/save.ts": FIXED,
      "src/save.test.ts": TEST.replace("test(", "test.skipIf(save(2) === 4)("),
    });
    expect(whyOf(await prove(base, skipped))).toBe("With the fix, it was skipped");
  });

  test("where the commit brings its own packages", async () => {
    const own = await made(base, "own", {
      "src/save.ts": FIXED,
      "src/save.test.ts": TEST,
      "node_modules/vitest/vitest.mjs": "",
    });
    expect(whyOf(await prove(base, own))).toContain("node_modules folder is committed");
  });

  test("when the sandbox doesn't hold: then nothing of the change runs", async () => {
    const { start, ran } = noSandbox(true);
    expect(whyOf(await prove(base, fix, { start }))).toContain("sandbox didn't hold");
    expect(ran).toEqual([]);
  });

  test("when the dependencies of either can't be installed", async () => {
    const locked = await made(base, "locked", {
      "package.json": '{"name":"x","dependencies":{"nope":"1.0.0"}}',
      "bun.lock": "not a lockfile",
      "src/save.ts": FIXED,
      "src/save.test.ts": TEST,
    });
    expect(whyOf(await prove(base, locked))).toContain("dependencies couldn't be installed");
  });

  test("when it is stopped, or the time is up, and its folders go all the same", async () => {
    const stopper = new AbortController();
    const { start, ran } = noSandbox(false, () => stopper.abort());
    expect(whyOf(await prove(base, fix, { start, signal: stopper.signal }))).toContain("no time");
    expect(ran).toHaveLength(1);
    expect(whyOf(await prove(base, fix, { left: () => 2 * 60_000 }))).toContain("no time left");
    expect(await readdir(join(dir, "codex", "wake"))).toEqual([]);
  });

  test("when a run takes too long", async () => {
    const start = async () => ({ code: 137, timedOut: true, stdout: "", stderr: "", cut: false });
    const { start: probe } = noSandbox();
    const late: typeof probe = async (cmd, o) =>
      cmd.includes("-e") ? await probe(cmd, o) : await start();
    expect(whyOf(await prove(base, fix, { start: late }))).toContain("it took over 300 seconds");
  });
});

test("what a Wake that stopped left is swept, and nothing that isn't on its record", async () => {
  const root = join(dir, "codex", "wake");
  const [left, other] = [join(root, "proof-left"), join(root, "proof-other")];
  for (const one of [left, other]) {
    await mkdir(one, { recursive: true });
    await writeFile(join(one, "x"), "x");
  }
  await rememberDesk(paths.desks, left);
  await sweepFolders(exec, paths.desks);
  expect(await there(left)).toBe(false);
  expect(await there(other)).toBe(true);
  expect(await madeDesks(paths.desks)).toEqual(["/nowhere"]);
});

describe("the tests from before that the fix changed", () => {
  test("are named in the proof, with what only tests use and their settings", async () => {
    const had = await made(base, "had", {
      "src/save.test.ts": OLD_TEST,
      "test/numbers.ts": "export const four = 5;\n",
      "src/__snapshots__/a.snap": "x\n",
      "bunfig.toml": "[test]\n",
    });
    const changed = await made(had, "changed", {
      "src/save.ts": FIXED,
      "src/save.test.ts": TEST,
      "src/old.test.ts": null,
      "test/numbers.ts": "export const four = 4;\n",
      "test/new.ts": "export const more = 1;\n",
      "src/__snapshots__/a.snap": "y\n",
      "bunfig.toml": "[test]\ntimeout = 9000\n",
    });
    const proved = await prove(had, changed);
    if ("none" in proved) throw new Error(proved.none);
    expect(proved.proof.earlier).toEqual({
      files: [
        { path: "bunfig.toml", how: "changed" },
        { path: "src/__snapshots__/a.snap", how: "changed" },
        { path: "src/old.test.ts", how: "removed" },
        { path: "src/save.test.ts", how: "changed" },
        { path: "test/numbers.ts", how: "changed" },
      ],
      more: 0,
    });
  });

  test("are at most 20, and the rest a number", () => {
    const entry = "100644,0";
    const changes = Array.from({ length: 25 }, (_, i) => ({
      path: `${i}${"a".repeat(i === 0 ? 300 : 1)}.test.ts`,
      before: "file" as const,
      after: "file" as const,
      entry,
    }));
    const { files, more } = earlierOf(changes, named, (path) => path);
    expect([files.length, more, files[0]?.path.length]).toEqual([20, 5, 200]);
  });
});
