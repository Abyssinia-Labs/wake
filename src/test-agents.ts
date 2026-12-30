// Agents that are plain shells, for the tests of whose a process is
// (run-groups.test.ts, run-groups-timing.test.ts).
import { afterAll, beforeAll, beforeEach, expect } from "bun:test";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Spawn, spawnClaude } from "./claude";
import { endLeftovers } from "./run-groups";
import { alive } from "./test-processes";

/** New for each file: one process runs them all, and this module once for them. */
export let dir = "";
export let file = "";
export const path = process.env.PATH;
export const started: number[] = [];
export type How = Parameters<Spawn>[1];
export const agent = (script: string, how: Partial<How> = {}) =>
  spawnClaude(["/bin/sh", "-c", script], {
    cwd: dir,
    stdin: "",
    timeoutMs: 60_000,
    onLine: () => {},
    ...how,
  });
/**
 * An agent that starts a child in a group of its own, which writes its number
 * to `to`, and that exits once there is a file `<to>.go`.
 */
export const detached = (to: string, stdio: "ignore" | "inherit"): string =>
  `exec '${process.execPath}' -e 'require("node:child_process").spawn("/bin/sh",["-c","echo $$ > ${to}; exec /bin/sleep 60"],{detached:true,stdio:"${stdio}"}).unref();setInterval(()=>{if(require("node:fs").existsSync("${to}.go"))process.exit()},50)'`;
/** Waits up to ten seconds for `is`; what depends on it says so when it never was. */
export async function until(is: () => Promise<boolean>): Promise<void> {
  for (const end = Date.now() + 10_000; Date.now() < end && !(await is()); ) await Bun.sleep(50);
}
/** Lets the agent of `detached` go once Wake has written its child down. */
export async function exitOnceSeen(to: string, child: number): Promise<string> {
  await until(async () => (await saved()).includes(`[${child},`));
  const then = await saved();
  await Bun.write(`${to}.go`, "");
  return then;
}
/** What the recovery file has, or nothing before its first line is written. */
export const saved = (): Promise<string> =>
  Bun.file(file)
    .text()
    .catch(() => "");
export const kept = (): Promise<unknown> => Bun.file(file).json();
export async function without<T>(what: () => Promise<T>): Promise<T> {
  process.env.PATH = join(dir, "nothing-here");
  try {
    return await what();
  } finally {
    process.env.PATH = path;
  }
}

/** Has Wake find a `ps` that does `first` and then lists as the real one. */
export async function fakePs(first: string): Promise<void> {
  const bin = await mkdtemp(join(dir, "bin-"));
  await Bun.write(join(bin, "ps"), `#!/bin/sh\n${first}\nexec ${Bun.which("ps")} "$@"\n`);
  await chmod(join(bin, "ps"), 0o755);
  process.env.PATH = `${bin}:${path}`;
}

/** A fresh recovery file for each test, and nothing left at the end. */
export function eachWithItsOwn(): void {
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "wake-groups-"));
    file = join(dir, "groups.json");
  });
  afterAll(async () => {
    for (const pid of started.splice(0)) if (alive(pid)) process.kill(pid, "SIGKILL");
    await rm(dir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await rm(file, { force: true });
    expect(await endLeftovers(file)).toBe(0);
  });
}
