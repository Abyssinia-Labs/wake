// Evidence of a fix, on real git and with real test runs (prove.ts): what
// shows it, what is against it, and all that is neither. The sandbox is
// faked but in the one test that needs Codex on this machine.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { exec, git } from "../exec";
import { madeDesks, madeWorktrees, rememberDesk } from "../made";
import { clone, dir, live, newHome, paths, REPO, setUp, tearDown, there } from "../test-incident";
import { sweepScratch } from "./places";
import { type Proved, shows } from "./prove";
import { BROKEN, FIXED, homeThere, made, named, noSandbox, prove, TEST } from "./test-prove";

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

const whyOf = (proved: Proved): string => ("none" in proved ? proved.none : "a proof");

describe("a proof", () => {
  test("has both commits, what ran, how each ended and its output, and leaves nothing behind", async () => {
    const { start, ran } = noSandbox();
    const folders: string[] = [];
    const proved = await prove(base, fix, { start, onFolder: (one) => folders.push(one) });
    if ("none" in proved) throw new Error(proved.none);
    const { proof } = proved;
    expect(proof).toMatchObject({
      what: "test",
      name: "src/save.test.ts > saves twice",
      detail: "bun test src/save.test.ts, 3 runs each",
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
      expect(cmd.slice(-4, -1)).toEqual(["test", "./src/save.test.ts", "--reporter=junit"]);
      expect(cmd.join(" ")).not.toContain("saves twice");
    }
    expect(folders).toHaveLength(2);
    for (const folder of folders) expect(await there(folder)).toBe(false);
    expect(await readdir(join(dir, "codex", "wake"))).toEqual([]);
    expect(await madeDesks(paths.desks)).toEqual(["/nowhere"]);
    expect(await madeWorktrees(paths.made)).toEqual([]);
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
  test("of a test that can't run without the fix's own new file", async () => {
    const split = await made(base, "split", {
      "src/twice.ts": FIXED,
      "src/save.test.ts": TEST.replace("./save", "./twice"),
    });
    expect(whyOf(await prove(base, split))).toMatch(/^Without the fix, it couldn't run: .*twice/);
  });

  test("of one that ends on an error without the fix, or isn't there by that name", async () => {
    const named2 = await made(base, "throws", {
      "src/save.ts": `${FIXED}export const again = (): number => 4;\n`,
      "src/save.test.ts":
        'import { expect, test } from "bun:test";\nimport * as all from "./save";\ntest("saves twice", () => expect(all.again()).toBe(4));\n',
    });
    expect(whyOf(await prove(base, named2))).toContain("without an assertion that failed");
    const other = { ...named, name: "saves thrice" };
    expect(whyOf(await prove(base, fix, { test: other }))).toContain('no test called "saves th');
  });

  test("of a file that isn't in the fix, or is a folder", async () => {
    const gone = { file: "src/nowhere.test.ts", name: null };
    expect(whyOf(await prove(base, fix, { test: gone }))).toContain("isn't a file in the fix");
    const folder = { file: "src", name: null };
    expect(whyOf(await prove(base, fix, { test: folder }))).toContain("isn't a file in the fix");
  });

  test("where the owner set no runner for the test's folder", async () => {
    const { start, ran } = noSandbox();
    const settings = [{ repo: REPO, folder: "packages/web", runner: "vitest" as const }];
    expect(whyOf(await prove(base, fix, { settings, start }))).toContain("no test runner is");
    expect(ran).toEqual([]);
  });

  test("when the fix made an earlier test ask for less, in its own file or another", async () => {
    const mine = await made(base, "had-one", { "src/save.test.ts": OLD_TEST });
    const own = await made(mine, "own", {
      // Breaks what an earlier test held, and drops that test.
      "src/save.ts": "export const save = (n: number): number => n * 2 || 1;\n",
      "src/save.test.ts": TEST,
    });
    expect(whyOf(await prove(mine, own))).toContain("The fix changed src/save.test.ts");
    const beside = await made(base, "beside", {
      "src/save.ts": "export const save = (n: number): number => n * 2 || 1;\n",
      "src/save.test.ts": TEST,
      "src/old.test.ts": null,
    });
    expect(whyOf(await prove(base, beside))).toContain("The fix changed src/old.test.ts");
    // One that only added to it is fine.
    const more = await made(mine, "more", {
      "src/save.ts": FIXED,
      "src/save.test.ts": `${OLD_TEST}${TEST.split("\n").slice(2).join("\n")}`,
    });
    expect(whyOf(await prove(mine, more))).toBe("a proof");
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
    expect(await madeWorktrees(paths.made)).toEqual([]);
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
  await sweepScratch(exec, paths.desks);
  expect(await there(left)).toBe(false);
  expect(await there(other)).toBe(true);
  expect(await madeDesks(paths.desks)).toEqual(["/nowhere"]);
});

// On a machine with Codex, as each that checks a fix is.
test.skipIf(!Bun.which("codex") || !!process.env.CI)(
  "in Codex's real sandbox a test can't read Wake's folder, write its checkout or reach a port",
  async () => {
    const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
    await writeFile(join(paths.home, "secret"), "x");
    const tries = `import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { save } from "./save";
const can = (f: () => unknown): boolean => { try { f(); return true; } catch { return false; } };
test("saves twice", async () => {
  const network = await fetch("http://127.0.0.1:${server.port}/", { signal: AbortSignal.timeout(500) })
    .then(() => true, (e) => e.name === "TimeoutError");
  const secret = can(() => readFileSync(${JSON.stringify(join(paths.home, "secret"))}));
  const checkout = can(() => writeFileSync(import.meta.dir + "/x", ""));
  const env = "CODEX_HOME" in process.env;
  expect({ network, secret, checkout, env, saved: save(2) }).toEqual(
    { network: false, secret: false, checkout: false, env: false, saved: 4 });
});
`;
    try {
      const hostile = await made(base, "hostile", {
        "src/save.ts": FIXED,
        "src/save.test.ts": tries,
      });
      const { start } = await import("./spawn");
      const proved = await prove(base, hostile, { start });
      if ("none" in proved) throw new Error(proved.none);
      expect(shows(proved.proof)).toBe(true);
      expect(proved.proof.before.output).toContain('"saved": 2');
    } finally {
      server.stop(true);
    }
  },
  60_000,
);
