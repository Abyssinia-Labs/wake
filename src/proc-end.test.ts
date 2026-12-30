// The PR 81 review, point 10: a program that ignored SIGTERM, or left a
// child holding its output, held the run for as long as it liked. The second
// review, point 5: one that ended when asked left its child running.
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnClaude } from "./claude";
import { exec } from "./exec";
import { finishWithin } from "./proc-end";
import { endAll, endLeftovers, goingOn } from "./run-groups";

const dir = await mkdtemp(join(tmpdir(), "wake-ends-"));
afterAll(() => rm(dir, { recursive: true, force: true }));

const shell = (script: string) => {
  const proc = Bun.spawn(["sh", "-c", script], {
    detached: true,
    stdout: "pipe",
    stderr: "ignore",
  });
  const out = new Response(proc.stdout).text();
  return { proc, finished: Promise.all([out, proc.exited]).then(([said]) => said.trim()) };
};
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** The number a script wrote to `file`, once it has. */
async function pidIn(file: string): Promise<number> {
  for (let i = 0; i < 100; i += 1) {
    const said = Number(
      await Bun.file(file)
        .text()
        .catch(() => ""),
    );
    if (said > 0) return said;
    await Bun.sleep(50);
  }
  throw new Error("nothing started");
}
/** A child that won't listen to SIGTERM and holds none of its parent's output. */
const stubborn = (file: string): string =>
  `(trap '' TERM; exec >/dev/null 2>&1; sh -c 'echo $PPID' > ${file}; while :; do sleep 1; done) &`;

test("one that ends in time is only waited for", async () => {
  const { proc, finished } = shell("echo hi");
  expect(await finishWithin(proc, finished, { timeoutMs: 5_000 })).toEqual({
    value: "hi",
    timedOut: false,
  });
});

test("one that won't listen is killed, and what it started with it", async () => {
  const { proc, finished } = shell("trap '' TERM; sleep 60 & echo $!; while :; do sleep 1; done");
  let child = 0;
  finished.then((said) => {
    child = Number(said);
  });
  const began = Date.now();
  const { timedOut } = await finishWithin(proc, finished, { timeoutMs: 300, graceMs: 200 });
  expect(timedOut).toBe(true);
  expect(Date.now() - began).toBeLessThan(6_000);
  expect(proc.signalCode).toBe("SIGKILL");
  await finished;
  expect(child).toBeGreaterThan(0);
  expect(alive(child)).toBe(false);
});

test("one that ends when asked takes a child that won't with it, however it was ended", async () => {
  for (const how of ["time", "stop"] as const) {
    const file = join(dir, `child-${how}`);
    const { proc, finished } = shell(
      `${stubborn(file)} trap 'exit 0' TERM; while :; do sleep 0.1; done`,
    );
    const child = await pidIn(file);
    const stop = new AbortController();
    if (how === "stop") setTimeout(() => stop.abort(), 100);
    await finishWithin(proc, finished, {
      timeoutMs: how === "time" ? 100 : 60_000,
      signal: stop.signal,
      graceMs: 500,
    });
    expect(proc.exitCode).toBe(0);
    expect(alive(child)).toBe(false);
  }
});

test("a child in a group of its own goes too, as an agent's commands are", async () => {
  const file = join(dir, "own-group");
  const inner = `require("node:child_process").spawn("sh",["-c",${JSON.stringify(`echo $$ > ${file}; trap "" TERM; while :; do sleep 1; done`)}],{detached:true,stdio:"ignore"});setInterval(()=>{},1000)`;
  const { proc, finished } = shell(`exec '${process.execPath}' -e '${inner}'`);
  const child = await pidIn(file);
  await finishWithin(proc, finished, { timeoutMs: 50, graceMs: 300 });
  expect(alive(child)).toBe(false);
});

test("what an incident's agent leaves running ends with it; another's is its own affair", async () => {
  for (const leaveNothing of [true, false]) {
    const file = join(dir, `left-${leaveNothing}`);
    const script = `sleep 30 >/dev/null 2>&1 & echo $! > ${file}`;
    const how = { cwd: dir, stdin: "", timeoutMs: 20_000, onLine: () => {}, leaveNothing };
    expect(await spawnClaude(["sh", "-c", script], how)).toEqual({ code: 0, timedOut: false });
    const child = await pidIn(file);
    expect(alive(child)).toBe(!leaveNothing);
    if (alive(child)) process.kill(child, "SIGKILL");
  }
});

test("when the listener stops, everything that is going stops", async () => {
  const file = join(dir, "at-stop");
  const { proc, finished } = shell(`${stubborn(file)} sleep 60`);
  const run = finishWithin(proc, finished, { timeoutMs: 60_000 });
  const child = await pidIn(file);
  await endAll(300);
  expect(alive(child)).toBe(false);
  expect((await run).timedOut).toBe(false);
});

test("the next listener ends the agents one that died left, and nobody else's process", async () => {
  const file = join(dir, "groups.json");
  expect(await endLeftovers(file)).toBe(0);
  const agent = shell("sleep 60 & sleep 60");
  const over = goingOn(agent.proc.pid, true);
  const [kept] = await Bun.file(file).json();
  expect(kept.pid).toBe(agent.proc.pid);
  const other = shell("sleep 60");
  await Bun.write(
    file,
    JSON.stringify([
      kept,
      // Its number is another program's by now, or it is from before the machine restarted.
      { pid: other.proc.pid, started: "Thu Jan  1 00:00:00 1970", at: Date.now() },
      { ...kept, pid: other.proc.pid, at: 1 },
      { pid: 1, started: "", at: Date.now() },
      "nonsense",
    ]),
  );
  expect(await endLeftovers(file)).toBe(1);
  await agent.finished;
  expect(alive(other.proc.pid)).toBe(true);
  other.proc.kill("SIGKILL");
  over();
  expect(await Bun.file(file).json()).toEqual([]);
}, 20_000);

test("a command with a time limit fails once it is over", async () => {
  const slow = await exec(["sleep", "30"], { timeoutMs: 200 });
  expect(slow.code).toBe(124);
  const quick = await exec(["sh", "-c", 'echo "$WAKE_T"'], {
    env: { WAKE_T: "x" },
    timeoutMs: 5_000,
  });
  expect(quick).toEqual({ code: 0, stdout: "x\n", stderr: "" });
});
