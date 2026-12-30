// How Wake starts each test runner it knows, and reads what it did. The
// command is all here: the check adds only a file, which was looked up in
// the commit first (carry.ts), and never as something a runner would read as
// an option or a pattern for more than that file.
import { constants } from "node:fs";
import { lstat, mkdir, open, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { FileRun } from "./judge";
import { firstError, testEnds } from "./report";
import { codexEnv, makeScratch, type Sandbox, sandboxed, testEnv } from "./sandbox";
import type { Runner } from "./setting";
import type { Start } from "./spawn";

const MOST_REPORT = 4 * 1024 * 1024;

export type Checkout = {
  /** The checkout's top folder, and the folder in it the runner starts from. */
  root: string;
  folder: string;
};

/** Where the programs really are, links followed. */
export type Tools = { bun: string; node: string | null };

/** What the proof says it ran, for people. */
export function commandOf(runner: Runner, file: string): string {
  return runner === "bun" ? `bun test ${file}` : `vitest run ${file}`;
}

/** The program the tests run in, which the sandbox is tried with. */
export function runtimeOf(runner: Runner, tools: Tools): string {
  return runner === "vitest" ? (tools.node ?? tools.bun) : tools.bun;
}

/** The PATH a test has: its runtime, and what every machine has. */
export const pathOf = (runtime: string): string => `${dirname(runtime)}:/usr/bin:/bin`;

async function isPlain(path: string, kind: "file" | "folder"): Promise<boolean> {
  const found = await lstat(path).catch(() => null);
  return kind === "file" ? (found?.isFile() ?? false) : (found?.isDirectory() ?? false);
}

/** Every folder from the runner's up to the checkout's top. */
export function upwards({ root, folder }: Checkout): string[] {
  const all = [join(root, folder)];
  while (all.at(-1) !== root) all.push(dirname(all.at(-1) ?? root));
  return all;
}

/** The repository's own Vitest, as its lockfile installed it. */
async function vitestOf(at: Checkout): Promise<string | null> {
  for (const folder of upwards(at)) {
    const found = join(folder, "node_modules", "vitest", "vitest.mjs");
    // The package is often a link into Bun's own folder; what it leads to is the lockfile's.
    if (await Bun.file(found).exists()) return found;
  }
  return null;
}

/**
 * Vite's own folders, which it can't do without: empty for each run, so
 * nothing goes from one to the next, and no part of the commit.
 */
async function viteFolders(at: Checkout): Promise<string[]> {
  const made: string[] = [];
  for (const folder of upwards(at)) {
    const modules = join(folder, "node_modules");
    if (!(await isPlain(modules, "folder"))) continue;
    for (const name of [".vite", ".vite-temp"]) {
      const one = join(modules, name);
      await rm(one, { recursive: true, force: true });
      await mkdir(one, { mode: 0o700 });
      made.push(one);
    }
  }
  return made;
}

/**
 * What the runner printed, without its remarks on the folders above the
 * checkout, which it looks for settings in and may not read (sandbox.ts).
 */
function without(printed: string, root: string): string {
  const above = /^error: Cannot read directory "(.*?)\/?": PermissionDenied$/;
  return printed
    .split("\n")
    .filter((line) => {
      const folder = line.match(above)?.[1];
      return folder === undefined || !root.startsWith(`${folder}/`);
    })
    .join("\n");
}

/** The report, unless the run left something else in its place. */
async function reportOf(path: string): Promise<string | null> {
  if (!(await isPlain(path, "file"))) return null;
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => null);
  if (!file) return null;
  try {
    return (await file.stat()).size > MOST_REPORT ? null : await file.readFile("utf8");
  } finally {
    await file.close();
  }
}

/** `run` has the exact file's tests and any other's the runner took along (judge.ts). */
export type RunFile = (o: {
  at: Checkout;
  /** From the repository's top folder. */
  file: string;
  scratch: string;
  timeoutMs: number;
  signal?: AbortSignal;
}) => Promise<{ run: FileRun; output: string }>;

/** Runs one test file once, in the sandbox, and says what became of each test in it. */
export function runFileWith(
  start: Start,
  o: { runner: Runner; box: Sandbox; tools: Tools },
): RunFile {
  return async ({ at, file, scratch, timeoutMs, signal }) => {
    await rm(scratch, { recursive: true, force: true });
    await makeScratch(scratch);
    const report = join(scratch, "report.xml");
    const broken = (why: string, output = "") => ({ run: { broken: why }, output });
    const runtime = runtimeOf(o.runner, o.tools);
    let cmd: string[];
    let writable: string[] = [];
    if (o.runner === "bun") {
      const inFolder = at.folder === "" ? file : file.slice(at.folder.length + 1);
      // Bun takes in no environment where it can't list the folders above, so its tests get it here.
      const env = join(scratch, "env.js");
      const all = JSON.stringify(testEnv(scratch, pathOf(runtime)));
      await writeFile(env, `Object.assign(process.env, ${all});\n`);
      // `./` makes it that file, and not every file with that in its name.
      cmd = [runtime, "test", `./${inFolder}`, `--preload=${env}`, "--reporter=junit"];
      cmd.push(`--reporter-outfile=${report}`);
    } else {
      const vitest = await vitestOf(at);
      if (!vitest) return broken("Vitest isn't installed there");
      writable = await viteFolders(at);
      // Only a filter: it runs `a.test.tsx` for `a.test.ts` too, so the report says which file each test is in.
      cmd = [runtime, vitest, "run", join(at.root, file), "--retry=0"];
      cmd.push("--reporter=default", "--reporter=junit", `--outputFile.junit=${report}`);
    }
    const inside = { cwd: join(at.root, at.folder), scratch, writable, cmd };
    const ended = await start(sandboxed(o.box, inside, pathOf(runtime)), {
      cwd: o.box.desk,
      env: codexEnv(o.box),
      timeoutMs,
      ...(signal ? { signal } : {}),
    });
    const [stdout, stderr] = [without(ended.stdout, at.root), without(ended.stderr, at.root)];
    const output = `${stdout}${stderr}`;
    if (ended.timedOut) {
      return broken(`it took over ${Math.round(timeoutMs / 1000)} seconds`, output);
    }
    if (ended.cut) return broken("it printed more than Wake reads", output);
    const xml = await reportOf(report);
    const tests = xml === null ? null : testEnds(o.runner, xml, stderr, at);
    if (!tests || tests.length === 0) {
      return broken(firstError(`${stderr}\n${stdout}`) || "it has no tests", output);
    }
    // Vitest reports a file that didn't load as one test with the file's name.
    const unloaded = tests.find(
      (one) => one.file === file && file.endsWith(one.name) && one.end === "threw",
    );
    if (unloaded) return broken(unloaded.said, output);
    return { run: { tests, exit: ended.code }, output };
  };
}
