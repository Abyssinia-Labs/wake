// The third PR 81 review: whose a process is. A number alone made a
// stranger's group Wake's to kill, a child in a group of its own was lost
// once the agent had exited, and without `ps` an agent outlived its time.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Spawn, spawnClaude } from "./claude";
import { processes } from "./processes";
import { endLeftovers } from "./run-groups";
import { alive, pidIn } from "./test-processes";

const dir = await mkdtemp(join(tmpdir(), "wake-groups-"));
const file = join(dir, "groups.json");
const path = process.env.PATH;
const started: number[] = [];
afterAll(async () => {
  for (const pid of started) if (alive(pid)) process.kill(pid, "SIGKILL");
  await rm(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  await rm(file, { force: true });
  expect(await endLeftovers(file)).toBe(0);
});

type How = Parameters<Spawn>[1];
const agent = (script: string, how: Partial<How> = {}) =>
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
const detached = (to: string, stdio: "ignore" | "inherit"): string =>
  `exec '${process.execPath}' -e 'require("node:child_process").spawn("/bin/sh",["-c","echo $$ > ${to}; exec /bin/sleep 60"],{detached:true,stdio:"${stdio}"}).unref();setInterval(()=>{if(require("node:fs").existsSync("${to}.go"))process.exit()},50)'`;
/** Waits up to ten seconds for `is`; what depends on it says so when it never was. */
async function until(is: () => Promise<boolean>): Promise<void> {
  for (const end = Date.now() + 10_000; Date.now() < end && !(await is()); ) await Bun.sleep(50);
}
/** Lets the agent of `detached` go once Wake has written its child down. */
async function exitOnceSeen(to: string, child: number): Promise<string> {
  await until(async () => (await saved()).includes(`[${child},`));
  const then = await saved();
  await Bun.write(`${to}.go`, "");
  return then;
}
/** What the recovery file has, or nothing before its first line is written. */
const saved = (): Promise<string> =>
  Bun.file(file)
    .text()
    .catch(() => "");
const kept = (): Promise<unknown> => Bun.file(file).json();
async function without<T>(what: () => Promise<T>): Promise<T> {
  process.env.PATH = join(dir, "nothing-here");
  try {
    return await what();
  } finally {
    process.env.PATH = path;
  }
}

/** Has Wake find a `ps` that does `first` and then lists as the real one. */
async function fakePs(first: string): Promise<void> {
  const bin = await mkdtemp(join(dir, "bin-"));
  await Bun.write(join(bin, "ps"), `#!/bin/sh\n${first}\nexec ${Bun.which("ps")} "$@"\n`);
  await chmod(join(bin, "ps"), 0o755);
  process.env.PATH = `${bin}:${path}`;
}

test("a child in its own group goes after its agent has exited: at the time limit, a stop and the end", async () => {
  const end = async (how: "time" | "stop" | "end") => {
    const to = join(dir, `detached-${how}`);
    // One that holds the output keeps the run open once the agent is gone.
    const script = detached(to, how === "end" ? "ignore" : "inherit");
    const stop = new AbortController();
    const run = agent(script, {
      signal: stop.signal,
      ...(how === "time" ? { timeoutMs: 12_000 } : {}),
      ...(how === "end" ? { leaveNothing: true } : {}),
    });
    const child = await pidIn(to);
    started.push(child);
    await exitOnceSeen(to, child);
    if (how === "stop") setTimeout(() => stop.abort(), 1_000);
    return { how, timedOut: (await run).timedOut, left: alive(child) };
  };
  expect(await Promise.all([end("time"), end("stop"), end("end")])).toEqual([
    { how: "time", timedOut: true, left: false },
    { how: "stop", timedOut: false, left: false },
    { how: "end", timedOut: false, left: false },
  ]);
  expect(await kept()).toEqual([]);
}, 30_000);

test("an ordinary run that ended by itself leaves what it started: that is its own affair", async () => {
  const to = join(dir, "its-own");
  const run = agent(`/bin/sleep 60 >/dev/null 2>&1 & echo $! > ${to}; /bin/sleep 0.5`);
  const child = await pidIn(to);
  started.push(child);
  expect(await run).toEqual({ code: 0, timedOut: false });
  expect(alive(child)).toBe(true);
});

test("after a crash, a group that has the agent's number by now is nobody's to end", async () => {
  const to = join(dir, "agent");
  const run = agent(`echo $$ > ${to}; exec /bin/sleep 60`);
  const leader = await pidIn(to);
  await until(async () => (await saved()).includes(`[${leader},`));
  const crashed = await Bun.file(file).text();
  // `ps` tells when a process began to the second.
  await Bun.sleep(1_100);
  // A stranger's group: its first process is gone, and another goes on.
  const there = join(dir, "stranger");
  const first = Bun.spawn(["/bin/sh", "-c", `/bin/sleep 60 & echo $! > ${there}`], {
    detached: true,
    stdout: "ignore",
  });
  await first.exited;
  const stranger = await pidIn(there);
  started.push(stranger);
  // The group's number is a stranger's by now, and one process of the run's goes on: only that one is ended.
  const [{ own }] = JSON.parse(crashed);
  await Bun.write(file, JSON.stringify([{ leader: first.pid, own }]));
  expect(await endLeftovers(file)).toBe(1);
  expect(alive(stranger)).toBe(true);
  expect(alive(leader)).toBe(false);
  await run;
  for (const number of [first.pid, stranger]) {
    await Bun.write(file, crashed.replaceAll(String(leader), String(number)));
    expect(await endLeftovers(file)).toBe(0);
    expect(alive(stranger)).toBe(true);
  }
}, 20_000);

test("after a crash, what the agent started goes, also when the agent itself is gone", async () => {
  const to = join(dir, "orphan");
  const crashed = join(dir, "crashed.json");
  // An ordinary run, which leaves its child when it ends: as if nobody had been there to end it.
  const run = agent(detached(to, "ignore"));
  const child = await pidIn(to);
  started.push(child);
  await Bun.write(crashed, await exitOnceSeen(to, child));
  await run;
  expect(alive(child)).toBe(true);
  expect(await endLeftovers(crashed)).toBe(1);
  expect(alive(child)).toBe(false);
  expect(await Bun.file(crashed).json()).toEqual([]);
}, 20_000);

test("without ps, a run still ends in time, an incident's doesn't start, and a listener does", async () => {
  await without(async () => {
    const to = join(dir, "no-ps");
    const began = Date.now();
    const run = agent(`echo $$ > ${to}; exec /bin/sleep 60`, { timeoutMs: 500 });
    started.push(await pidIn(to));
    expect((await run).timedOut).toBe(true);
    expect(Date.now() - began).toBeLessThan(8_000);
    expect(alive(await pidIn(to))).toBe(false);

    // Refused before it is started: there is no such program.
    const how = { cwd: dir, stdin: "", timeoutMs: 1_000, onLine: () => {}, leaveNothing: true };
    await expect(spawnClaude([join(dir, "no-such-agent")], how)).rejects.toThrow("(ps)");

    await Bun.write(file, "[]\n");
    expect(await endLeftovers(file)).toBe(0);
  });
  // What can't be told apart now is kept for a listener that can.
  const theirs = [{ leader: 2, own: [[2, "Thu Jan  1 00:00:00 1970"]] }];
  await Bun.write(file, JSON.stringify(theirs));
  await without(async () => expect(await endLeftovers(file)).toBe(0));
  await agent("exit 0");
  expect(await kept()).toEqual(theirs);
}, 20_000);

test("an incident's agent whose processes can't be listed once it is there is ended again", async () => {
  const used = join(dir, "used");
  await fakePs(`[ -e ${used} ] && exit 1; /usr/bin/touch ${used}`);
  try {
    const began = Date.now();
    const run = agent("exec /bin/sleep 60 # the refused one", { leaveNothing: true });
    await expect(run).rejects.toThrow("(ps)");
    expect(Date.now() - began).toBeLessThan(15_000);
  } finally {
    process.env.PATH = path;
  }
  const listed = Bun.spawnSync(["ps", "-axo", "ppid=,args="]).stdout.toString().split("\n");
  const mine = listed.filter((line) => line.trim() === `${process.pid} /bin/sleep 60`);
  expect(mine).toEqual([]);
}, 20_000);

// The fourth PR 81 review.
test("what a recovery finds is on the file before anything is signalled", async () => {
  const to = join(dir, "found");
  const snap = join(dir, "at-the-signal.json");
  // Asked to end, it keeps the file as it is then: all that a recovery cut off here leaves the next one.
  const script = `trap '/bin/cp ${file} ${snap}; exit 0' TERM; /bin/sleep 60 >/dev/null 2>&1 & echo $! > ${to}; wait`;
  const first = Bun.spawn(["/bin/sh", "-c", script], { detached: true, stdout: "ignore" });
  const child = await pidIn(to);
  started.push(first.pid, child);
  const lstart = Bun.spawnSync(["ps", "-o", "lstart=", "-p", String(first.pid)], {
    env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
  });
  const own = [[first.pid, lstart.stdout.toString().trim()]];
  await Bun.write(file, JSON.stringify([{ leader: first.pid, own }]));
  expect(await endLeftovers(file)).toBe(1);
  expect(alive(child)).toBe(false);
  expect(await Bun.file(snap).text()).toContain(`[${child},`);
  expect(await kept()).toEqual([]);
}, 20_000);

test("a ps that hangs and won't be asked to end holds up neither the listener nor an ending", async () => {
  const hangs = join(dir, "hangs");
  await fakePs(`[ -e ${hangs} ] && { trap '' TERM; /bin/sleep 9; }`);
  let gap = 0;
  let last = Date.now();
  const beat = setInterval(() => {
    gap = Math.max(gap, Date.now() - last);
    last = Date.now();
  }, 50);
  try {
    const to = join(dir, "hung-child");
    const stop = new AbortController();
    const recorded = agent(detached(to, "inherit"), { signal: stop.signal });
    const child = await pidIn(to);
    started.push(child);
    await until(async () => (await saved()).includes(`[${child},`));
    await Bun.write(hangs, "");
    const began = Date.now();
    stop.abort();
    const short = agent("exec /bin/sleep 60", { timeoutMs: 300 });
    expect((await short).timedOut).toBe(true);
    await recorded;
    // What was written down is ended without a new listing.
    expect(alive(child)).toBe(false);
    expect(Date.now() - began).toBeLessThan(5_000);
    expect(gap).toBeLessThan(1_500);
  } finally {
    clearInterval(beat);
    process.env.PATH = path;
  }
  // The one that hung is out of the next test's way.
  while (!(await processes())) await Bun.sleep(100);
}, 30_000);

test("one look serves all runs, and none is taken when nothing runs", async () => {
  const looks = join(dir, "looks");
  const count = async (): Promise<number> => (await Bun.file(looks).text()).length / 2;
  const lock = join(dir, "looking");
  const twice = join(dir, "two-at-once");
  await fakePs(
    `echo x >> ${looks}; /bin/mkdir ${lock} || echo x >> ${twice}; /bin/sleep 0.2; /bin/rmdir ${lock}`,
  );
  try {
    const stop = new AbortController();
    const runs = [1, 2, 3, 4].map(() => agent("exec /bin/sleep 60", { signal: stop.signal }));
    // As they start: one, and one more for those it was too early for.
    await until(async () => (await Bun.file(looks).exists()) && (await count()) > 1);
    const began = await count();
    expect(began).toBe(2);
    await until(async () => (await count()) > began);
    expect(await count()).toBe(began + 1);
    stop.abort();
    await Promise.all(runs);
    // The looks at their exits are over once one asked for now is.
    await processes();
    const after = await count();
    await Bun.sleep(3_500);
    expect(await count()).toBe(after);
    expect(await Bun.file(twice).exists()).toBe(false);
  } finally {
    process.env.PATH = path;
  }
}, 20_000);
