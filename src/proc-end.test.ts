// The PR 81 review, point 10: a program that ignored SIGTERM, or left a
// child holding its output, held the run for as long as it liked.
import { expect, test } from "bun:test";
import { exec } from "./exec";
import { finishWithin } from "./proc-end";

const shell = (script: string) => {
  const proc = Bun.spawn(["sh", "-c", script], { stdout: "pipe", stderr: "ignore" });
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
  expect(Date.now() - began).toBeLessThan(5_000);
  expect(proc.signalCode).toBe("SIGKILL");
  await finished;
  expect(child).toBeGreaterThan(0);
  expect(alive(child)).toBe(false);
});

test("one whose child keeps its output open is left, without an answer", async () => {
  const { proc, finished } = shell("sleep 8 & exit 0");
  const began = Date.now();
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 200);
  const ended = await finishWithin(proc, finished, {
    timeoutMs: 60_000,
    signal: stop.signal,
    graceMs: 200,
  });
  expect(ended).toEqual({ value: null, timedOut: false });
  expect(Date.now() - began).toBeLessThan(6_000);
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
