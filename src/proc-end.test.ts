// The PR 81 review, point 10: a program that ignored SIGTERM, or left a
// child holding its output, held the run for as long as it liked. The second
// review, point 5: one that ended when asked left its child running.
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exec } from "./exec";
import { finishWithin } from "./proc-end";
import { endAll, endLeftovers } from "./run-groups";
import { alive, pidIn } from "./test-processes";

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

test("when the listener stops, everything that is going stops", async () => {
  const file = join(dir, "at-stop");
  const { proc, finished } = shell(`${stubborn(file)} sleep 60`);
  const stop = new AbortController();
  const run = finishWithin(proc, finished, { timeoutMs: 60_000, signal: stop.signal });
  const child = await pidIn(file);
  // Being stopped already, with ten seconds to go, doesn't hold the listener up.
  stop.abort();
  const began = Date.now();
  await endAll(300);
  expect(Date.now() - began).toBeLessThan(5_000);
  expect(alive(child)).toBe(false);
  expect((await run).timedOut).toBe(false);
  // Nothing starts any more, until a listener does.
  expect((await exec(["true"])).code).toBe(143);
  await endLeftovers(join(dir, "groups.json"));
  expect((await exec(["true"])).code).toBe(0);
});

test("a command with a time limit fails once it is over", async () => {
  const slow = await exec(["sleep", "30"], { timeoutMs: 200 });
  expect(slow.code).toBe(124);
  const quick = await exec(["sh", "-c", 'echo "$WAKE_T"'], {
    env: { WAKE_T: "x" },
    timeoutMs: 5_000,
  });
  expect(quick).toEqual({ code: 0, stdout: "x\n", stderr: "" });
});
