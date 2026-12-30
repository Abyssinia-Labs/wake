// How Chrome is started, waited for and ended, with a program in its place:
// what it says is this test's, and what never comes is waited for no longer
// than its time.
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startChrome } from "./chrome";

let dir = "";
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "wake-no-chrome-"));
});
afterAll(async () => await rm(dir, { recursive: true, force: true }));

/** Answers the first thing it is asked, and nothing after it. */
const FIRST = `printf '{"id":1,"result":{}}\\0' >&4`;

async function program(name: string, lines: string[]): Promise<string> {
  const file = join(dir, name);
  await Bun.write(file, ["#!/bin/sh", ...lines].join("\n"));
  await chmod(file, 0o755);
  return file;
}
const proxy = "http://wake:word@127.0.0.1:9";
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("a start that says nothing, or ends, is told as that", async () => {
  const from = Date.now();
  const silent = startChrome(await program("silent", ["exec sleep 30"]), { proxy, answerMs: 300 });
  await expect(silent).rejects.toThrow("Chrome was started and never said a word");
  const ends = startChrome("/usr/bin/false", { proxy });
  await expect(ends).rejects.toThrow("Chrome was started and ended");
  expect(Date.now() - from).toBeLessThan(5_000);
});

test("an answer that never comes ends by itself, with the name of what was asked", async () => {
  const chrome = await startChrome(await program("mute", [FIRST, "exec sleep 30"]), { proxy });
  try {
    const drawn = chrome.send("Page.captureScreenshot", {}, "page", 200);
    await expect(drawn).rejects.toThrow("Chrome didn't answer Page.captureScreenshot within 0.2");
  } finally {
    await chrome.close();
  }
});

test("a stop ends it at once, with all it started", async () => {
  const pids = join(dir, "pids");
  const lines = [
    FIRST,
    "sleep 30 &",
    `echo "$$ $!" > ${pids}.new`,
    `mv ${pids}.new ${pids}`,
    "wait",
  ];
  const stop = new AbortController();
  const chrome = await startChrome(await program("parent", lines), { proxy, signal: stop.signal });
  while (!(await Bun.file(pids).exists())) await Bun.sleep(10);
  const all = (await Bun.file(pids).text()).trim().split(" ").map(Number);
  expect(all.map(alive)).toEqual([true, true]);
  const asked = chrome.send("Page.navigate");
  stop.abort();
  await expect(asked).rejects.toThrow("Chrome ended");
  await chrome.ended;
  await Bun.sleep(100);
  expect(all.map(alive)).toEqual([false, false]);
  await chrome.close();
  const late = startChrome("/bin/sleep", { proxy, signal: stop.signal });
  await expect(late).rejects.toThrow("Chrome was started and was stopped");
});

test("a folder that can't be made ready isn't left behind", async () => {
  const [before, own] = [process.env.TMPDIR, join(dir, "own")];
  await mkdir(own);
  process.env.TMPDIR = own;
  const write = spyOn(Bun, "write").mockRejectedValueOnce(new Error("the disk is full"));
  try {
    await expect(startChrome("/usr/bin/false", { proxy })).rejects.toThrow("the disk is full");
    expect(await readdir(own)).toEqual([]);
  } finally {
    write.mockRestore();
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
  }
});
