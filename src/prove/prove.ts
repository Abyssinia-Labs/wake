// Evidence of a fix (WAK-33). A checking agent's yes is its own word, since
// an agent can say anything. So Wake runs the one test it names itself: on
// plain exports of both versions no agent has been in, by a runner the
// machine's owner allowed there, in a sandbox without network, three times
// on each. Without the fix it has to fail on an assertion each time, and
// with it pass. The test is the fix's own: this shows that it tells the two
// versions apart, and never that it is about what broke.
import { realpath } from "node:fs/promises";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import { PROOF_DETAIL, PROOF_NAME, PROOF_OUTPUT, type Proof } from "../contract-prove";
import { Shareable } from "../errors";
import type { Exec } from "../exec";
import { installDependencies } from "../install";
import { messageOf } from "../log";
import { exists } from "../worktree";
import { carried, changesOf, earlierOf, hasFile } from "./carry";
import { endOf, type FileRun, judge } from "./judge";
import { type NamedTest, titleOf } from "./named-test";
import { exportTo, makeFolder, type PlaceOptions, removeFolder } from "./places";
import {
  commandOf,
  pathOf,
  type RunFile,
  runFileWith,
  runtimeOf,
  type Tools,
  upwards,
} from "./runners";
import { holds, makeScratch, runtimeReads, type Sandbox } from "./sandbox";
import { scrub, scrubLine } from "./scrub";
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
const MOST_CARRIED = 200;
/** Why there is none, for the answer. */
const MOST_WHY = 300;

export type ProveOptions = PlaceOptions & {
  repo: string;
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

/** The one way out of here: whatever it says, of a test or of an error, is scrubbed (scrub.ts). */
export async function proveTest(o: ProveOptions): Promise<Proved> {
  const over: (() => Promise<void>)[] = [];
  const folders: string[] = [];
  try {
    return leaving(await prove(o, over, folders), folders);
  } catch (error) {
    o.say(`the proof stopped: ${messageOf(error)}`);
    const why = error instanceof Shareable ? error.message : "Wake hit an error on this machine";
    return leaving(none(why), folders);
  } finally {
    for (const clean of over.reverse()) {
      await clean().catch((error) =>
        o.say(`a folder of the proof's stays for now: ${messageOf(error)}`),
      );
    }
  }
}

function leaving(proved: Proved, folders: readonly string[]): Proved {
  if ("none" in proved) return none(scrubLine(proved.none, folders, MOST_WHY));
  const { proof } = proved;
  const side = ({ commit, result, output }: Proof["before"]): Proof["before"] => {
    const said = scrub(output ?? "", folders, PROOF_OUTPUT);
    return { commit, result, ...(said ? { output: said } : {}) };
  };
  return {
    proof: {
      what: proof.what,
      name: scrubLine(proof.name, folders, PROOF_NAME),
      detail: scrubLine(proof.detail ?? "", folders, PROOF_DETAIL),
      earlier: proof.earlier,
      before: side(proof.before),
      after: side(proof.after),
    },
  };
}

async function prove(
  o: ProveOptions,
  over: (() => Promise<void>)[],
  folders: string[],
): Promise<Proved> {
  const { exec: run, clone, base, commit, test } = o;
  const setting = settingFor(o.settings, o.repo, test.file);
  if (!setting) return none(`no test runner is allowed for ${test.file} on this machine`);
  if (!(await hasFile(run, clone, commit, test.file))) {
    return none(`${test.file} isn't a file in the fix`);
  }
  const changes = await changesOf(run, clone, base, commit);
  const carry = carried(changes, test);
  if (carry.length > MOST_CARRIED) return none("the fix changes more test files than Wake carries");
  const tools = await toolsOf(o.which ?? Bun.which);
  if (!tools) return none("Bun or Codex isn't installed on this machine");

  const until = Date.now() + Math.min(PROOF_MS, o.left() - ANSWER_MS);
  const cleaning: Exec = (cmd, how) => o.last(cmd, { ...how, timeoutMs: CLEAN_UP_MS });
  const folder = await makeFolder(o);
  over.push(() => removeFolder(cleaning, o.desks, folder));
  const [old, fixed] = [join(folder, "without"), join(folder, "with")];
  folders.push(old, fixed, folder);
  const { runner, folder: from } = setting;
  for (const [root, sha] of [
    [old, base],
    [fixed, commit],
  ] as const) {
    const index = `${root}.index`;
    await exportTo(run, {
      clone,
      commit: sha,
      folder: root,
      index,
      ...(root === old ? { over: carry } : {}),
    });
    // Packages the commit brings itself aren't what its lockfile says, and could hold any runner.
    const modules = upwards({ root, folder: from }).map((one) => join(one, "node_modules"));
    if ((await Promise.all(modules.map(exists))).includes(true)) {
      return none("a node_modules folder is committed there, so Wake can't install its own");
    }
    if (!(await ready(run, root, o.say))) return none("its dependencies couldn't be installed");
  }

  const runtime = runtimeOf(runner, tools);
  const home = await realpath(userInfo().homedir);
  const [desk, codexHome] = [join(folder, "desk"), join(folder, "codex")];
  await makeScratch(desk);
  await makeScratch(codexHome);
  const box: Sandbox = {
    codex: tools.codex,
    codexHome,
    desk,
    reads: [old, fixed, ...(await runtimeReads(runtime, home))],
  };
  const start = o.start ?? realStart;
  const probe = {
    cwd: fixed,
    scratch: join(folder, "probe"),
    closed: {
      markers: [await realpath(o.home), folder],
      files: [join(clone, ".git", "HEAD")],
      folders: [home, dirname(home), folder, "/Volumes"],
    },
    name: `proof-${o.newId()}.probe`,
    runtime,
    path: pathOf(runtime),
  };
  if (!(await holds(start, box, probe, 60_000))) {
    return none("this machine's sandbox didn't hold, so Wake ran nothing in it");
  }

  const once = runOnce(runFileWith(start, { runner, box, tools }), {
    folder: from,
    scratch: join(folder, "run"),
    until,
    ...(o.signal ? { signal: o.signal } : {}),
  });
  o.say(`running ${titleOf(test)} without the fix and with it, ${ROUNDS} times each`);
  const seen = await rounds(once, { old, fixed, test });
  if ("none" in seen) return seen;
  const judged = judge(test, seen.before, seen.after);
  if ("unclear" in judged) return none(judged.unclear);
  return {
    proof: {
      what: "test",
      name: titleOf(test),
      detail: `${commandOf(runner, test.file)}, ${ROUNDS} runs each`,
      earlier: earlierOf(changes, test, (path) => scrubLine(path, folders, path.length)),
      before: { commit: base, result: judged.before, output: seen.outputs.before },
      after: { commit, result: judged.after, output: seen.outputs.after },
    },
  };
}

async function toolsOf(
  which: (program: string) => string | null,
): Promise<(Tools & { codex: string }) | null> {
  const [bun, codex, node] = [which("bun"), which("codex"), which("node")];
  if (!bun || !codex) return null;
  // As they really are, since only that much is open to a test.
  return { bun: await realpath(bun), codex, node: node ? await realpath(node) : null };
}

/** Installs an export's dependencies from its lockfile (install.ts); one that has any must get them. */
async function ready(run: Exec, cwd: string, say: (line: string) => void): Promise<boolean> {
  const locked = (await exists(join(cwd, "bun.lock"))) || (await exists(join(cwd, "bun.lockb")));
  return !locked || (await installDependencies(run, cwd, say));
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
      if (!ran) return none("there was no time left to run the test often enough");
      seen[side].push(ran.run);
      seen.outputs[side] = ran.output;
      const end = endOf(ran.run, o.test);
      if ("unclear" in end) {
        return none(`${side === "before" ? "Without" : "With"} the fix, ${end.unclear}`);
      }
    }
  }
  return seen;
}
