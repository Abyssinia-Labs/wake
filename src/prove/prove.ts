// Evidence of a fix (WAK-33). A checking agent's yes is its own word, since
// an agent can say anything. So Wake runs the test it names itself: in two
// checkouts no agent has been in, by a runner the machine's owner allowed
// there, in a sandbox without network, three times on each version. Without
// the fix it has to fail on an assertion each time, and with it pass. The
// test is the fix's own: this shows that it tells the two versions apart,
// and never that it is about what broke.
import { realpath } from "node:fs/promises";
import { userInfo } from "node:os";
import { dirname, join, relative } from "node:path";
import { PROOF_DETAIL, PROOF_NAME, PROOF_OUTPUT, type Proof } from "../contract-prove";
import { Shareable } from "../errors";
import type { Exec } from "../exec";
import { installDependencies } from "../install";
import { messageOf } from "../log";
import { readDenials, TOOLCHAINS } from "../read-fence";
import { exists } from "../worktree";
import { gitDirsOf } from "../worktree-pointers";
import { type Change, carried, changesOf, earlier, hasFile, putInto } from "./carry";
import { endOf, type FileRun, judge, weakened } from "./judge";
import { isTest, type NamedTest, titleOf } from "./named-test";
import {
  checkout,
  makeScratchFolder,
  type PlaceOptions,
  removeCheckout,
  removeScratch,
  stateOf,
} from "./places";
import { commandOf, type RunFile, runFileWith, runtimeOf, type Tools } from "./runners";
import { holds, type Sandbox } from "./sandbox";
import { scrub } from "./scrub";
import { type ProofSetting, settingFor } from "./setting";
import { start as realStart, type Start } from "./spawn";

/** Of a test that passes now and then, three in a row on both sides are rare. */
export const ROUNDS = 3;
/** One run of one file. */
const RUN_MS = 5 * 60_000;
/** All of a proof, and what it leaves of the run's time for the answer. */
const PROOF_MS = 15 * 60_000;
const ANSWER_MS = 2 * 60_000;
/** Too little to start another run in. */
const LEAST_MS = 5_000;
const CLEAN_UP_MS = 30_000;
/** Test files the fix changed that are run as they were before; a fix that changes more needs a person. */
const MOST_EARLIER = 10;
const MOST_CARRIED = 200;

export type ProveOptions = PlaceOptions & {
  exec: Exec;
  /** For after the run's time is over. */
  last: Exec;
  base: string;
  commit: string;
  test: NamedTest;
  settings: readonly ProofSetting[];
  /** Wake's folder, which no test may read. */
  home: string;
  /** What is left of the run's time. */
  left: () => number;
  signal?: AbortSignal;
  say: (line: string) => void;
  start?: Start;
  which?: (program: string) => string | null;
};

/** What Wake saw, or in words for people why it can't say. */
export type Proved = { proof: Proof } | { none: string };

const none = (why: string): { none: string } => ({ none: why });

/** Whether it shows the fix: only then does it back a yes. */
export const shows = (proof: Proof): boolean =>
  proof.before.result === "failed" && proof.after.result === "passed";

export async function proveTest(o: ProveOptions): Promise<Proved> {
  const over: (() => Promise<void>)[] = [];
  try {
    return await prove(o, over);
  } catch (error) {
    o.say(`the proof stopped: ${messageOf(error)}`);
    return none(error instanceof Shareable ? error.message : "Wake hit an error on this machine");
  } finally {
    for (const clean of over.reverse()) {
      await clean().catch((error) =>
        o.say(`a folder of the proof's stays for now: ${messageOf(error)}`),
      );
    }
  }
}

async function prove(o: ProveOptions, over: (() => Promise<void>)[]): Promise<Proved> {
  const { exec: run, clone, base, commit, test } = o;
  const setting = settingFor(o.settings, o.repo, test.file);
  if (!setting) return none(`no test runner is allowed for ${test.file} on this machine`);
  if (!(await hasFile(run, clone, commit, test.file))) {
    return none(`${test.file} isn't a file in the fix`);
  }
  const changes = await changesOf(run, clone, base, commit);
  const [carry, before] = [carried(changes, test), earlier(changes, test)];
  if (carry.length > MOST_CARRIED || before.filter(isTest).length > MOST_EARLIER) {
    return none("the fix changes more test files than Wake checks");
  }
  const tools = toolsOf(o.which ?? Bun.which);
  if (!tools) return none("Bun isn't installed on this machine");

  const until = Date.now() + Math.min(PROOF_MS, o.left() - ANSWER_MS);
  const cleaning: Exec = (cmd, how) => o.last(cmd, { ...how, timeoutMs: CLEAN_UP_MS });
  const scratch = await makeScratchFolder(o);
  over.push(() => removeScratch(cleaning, o.records.desks, scratch));
  const place = async (sha: string): Promise<string> =>
    await checkout(run, o, sha, (cwd) => over.push(() => removeCheckout(cleaning, o, cwd)));
  const old = await place(base);
  const fixed = await place(commit);
  for (const one of [old, fixed]) {
    if (!(await ready(run, one, o.say))) return none("its dependencies couldn't be installed");
  }

  const untouched = await stateOf(run, clone, fixed);

  const box = await boxOf(o, [old, fixed, scratch], tools);
  const { runner, folder } = setting;
  const start = o.start ?? realStart;
  const probe = {
    cwd: fixed,
    scratch: join(scratch, "probe"),
    secret: join(o.home, `proof-${o.newId()}.probe`),
    runtime: runtimeOf(runner, tools),
    path: tools.path,
  };
  over.push(async () => await Bun.file(probe.secret).delete());
  if (!(await holds(start, box(scratch), probe, 60_000))) {
    return none("this machine's sandbox didn't hold, so Wake ran nothing in it");
  }

  const once = runOnce(runFileWith(start, { runner, box: box(scratch), tools }), {
    folder,
    scratch: join(scratch, "run"),
    until,
    ...(o.signal ? { signal: o.signal } : {}),
  });
  await putInto(run, { clone, cwd: old, commit, paths: carry });
  o.say(`running ${titleOf(test)} without the fix and with it, ${ROUNDS} times each`);
  const seen = await rounds(once, { old, fixed, test });
  if ("none" in seen) return seen;
  const judged = judge(test, seen.before, seen.after);
  if ("unclear" in judged) return none(judged.unclear);
  if ((await stateOf(run, clone, fixed)) !== untouched) {
    return none("the fix's checkout changed while its test ran");
  }
  if (judged.before === "failed" && judged.after === "passed") {
    const less = await stillHolds(once, run, { ...o, old, fixed, changes, before, setting });
    if (less) return none(less);
  }
  const folders = [old, fixed, scratch];
  const side = (sha: string, result: "passed" | "failed", output: string) => {
    const said = scrub(output, folders, PROOF_OUTPUT);
    return { commit: sha, result, ...(said ? { output: said } : {}) };
  };
  const command = `${commandOf(runner, test.file)}, ${ROUNDS} runs each`;
  return {
    proof: {
      what: "test",
      name: titleOf(test).slice(0, PROOF_NAME),
      detail: command.slice(0, PROOF_DETAIL),
      before: side(base, judged.before, seen.outputs.before),
      after: side(commit, judged.after, seen.outputs.after),
    },
  };
}

function toolsOf(which: (program: string) => string | null): Tools | null {
  const bun = which("bun");
  const path = process.env.PATH ?? "/usr/bin:/bin";
  return bun ? { bun, node: which("node"), path } : null;
}

/** Installs a checkout's dependencies from its lockfile (install.ts); one that has any must get them. */
async function ready(run: Exec, cwd: string, say: (line: string) => void): Promise<boolean> {
  const locked = (await exists(join(cwd, "bun.lock"))) || (await exists(join(cwd, "bun.lockb")));
  return !locked || (await installDependencies(run, cwd, say));
}

/** The sandbox around these folders: of the home, a test reads them, the clone's git folder and the toolchains. */
async function boxOf(
  o: ProveOptions,
  folders: readonly string[],
  tools: Tools,
): Promise<(desk: string) => Sandbox> {
  const home = await realpath(userInfo().homedir);
  const { commonDir } = await gitDirsOf(o.clone, folders[0] ?? "");
  const keep = [...folders, commonDir, ...TOOLCHAINS.map((one) => join(home, one))];
  for (const program of [tools.bun, tools.node]) {
    if (!program) continue;
    // The program's whole install; never a folder right under the home.
    const install = dirname(dirname(await realpath(program)));
    if (relative(home, install).split("/").length >= 2) keep.push(install);
  }
  const wake = await realpath(o.home).catch(() => o.home);
  const denied = [...(await readDenials({ home, keep })), wake];
  return (desk) => ({ desk, denied: [...new Set(denied)] });
}

type Once = (root: string, file: string) => Promise<{ run: FileRun; output: string } | null>;

/** Runs a file once, or null when there is no time or no wish to go on. */
function runOnce(
  runFile: RunFile,
  o: { folder: string; scratch: string; until: number; signal?: AbortSignal },
): Once {
  return async (root, file) => {
    const timeoutMs = Math.min(RUN_MS, o.until - Date.now());
    if (timeoutMs < LEAST_MS || o.signal?.aborted) return null;
    const { folder, scratch, signal } = o;
    const at = { root, folder };
    const ran = await runFile({ at, file, scratch, timeoutMs, ...(signal ? { signal } : {}) });
    // What was ended half-way says nothing.
    return signal?.aborted ? null : ran;
  };
}

const CUT = none("there was no time left to run the test often enough");

type Rounds = {
  before: FileRun[];
  after: FileRun[];
  outputs: { before: string; after: string };
};

/** The rounds, one version after the other, given up as soon as one can't be told. */
async function rounds(
  once: Once,
  o: { old: string; fixed: string; test: NamedTest },
): Promise<Rounds | { none: string }> {
  const seen: Rounds = { before: [], after: [], outputs: { before: "", after: "" } };
  for (let i = 0; i < ROUNDS; i += 1) {
    for (const [side, root] of [
      ["before", o.old],
      ["after", o.fixed],
    ] as const) {
      const ran = await once(root, o.test.file);
      if (!ran) return CUT;
      seen[side].push(ran.run);
      seen.outputs[side] = ran.output;
      const end = endOf(ran.run, o.test, side === "after");
      if ("unclear" in end) {
        return none(`${side === "before" ? "Without" : "With"} the fix, ${end.unclear}`);
      }
    }
  }
  return seen;
}

/** Why the tests as they were before the fix say otherwise, or null when they hold with it too. */
async function stillHolds(
  once: Once,
  run: Exec,
  o: ProveOptions & {
    old: string;
    fixed: string;
    changes: readonly Change[];
    before: readonly string[];
    setting: ProofSetting;
  },
): Promise<string | null> {
  const files = o.before.filter(
    (file) =>
      file === o.test.file || (isTest(file) && settingFor(o.settings, o.repo, file) === o.setting),
  );
  if (files.length === 0) return null;
  const paths = o.before;
  await putInto(run, { clone: o.clone, cwd: o.old, commit: o.base, paths });
  await putInto(run, { clone: o.clone, cwd: o.fixed, commit: o.base, paths });
  o.say(`running ${files.length} test file${files.length === 1 ? "" : "s"} as before the fix`);
  for (const file of files) {
    const named = file === o.test.file;
    const was = named ? undefined : await once(o.old, file);
    if (was === null) return CUT.none;
    const now = await once(o.fixed, file);
    if (!now) return CUT.none;
    const less = weakened(file, { named, ...(was ? { before: was.run } : {}), after: now.run });
    if (less) return less;
  }
  return null;
}
