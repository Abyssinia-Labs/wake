// The processes a run is made of, so Wake can end all of them. A process is
// known by its number and when it began, never by a number alone, a group's
// either: numbers are used again, and ending a stranger's program is worse
// than leaving a child behind. So Wake writes down, while a run goes, what
// the run has started, and signals only what is written down and still the
// same. One look at the machine's processes every few seconds serves all
// runs together. What starts and loses its parent between two looks is
// missed (the spec's "What Wake does", a known limit).
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { messageOf, note } from "./log";
import { type Listed, processes } from "./processes";

/** How long a run's processes have to end by themselves once asked. */
export const GRACE_MS = 10_000;
/** How long they may take to be gone once killed, both tries together. */
const LAST_MS = 2_000;
const LOOK_MS = 100;
const SAMPLE_MS = 3_000;

/** A program Wake started itself: while it hasn't reported its end, its number can be nobody else's. */
export type Child = {
  readonly pid: number;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
};

export type Started = {
  /** The first process, which leads the group it began. */
  leader: number;
  /** Absent for one that an earlier listener started. */
  child?: Child;
  /** Kept in the file, for the next listener should this one die. */
  agent: boolean;
  /** Every process of the run's as last seen: its number, and when it began. */
  own: Map<number, string>;
  /** When asking is over and killing begins. */
  killAt: number;
  ending?: Promise<void>;
};
type Saved = { leader: number; own: [number, string][] };

/** The agents and commands of this process's that are going. */
const going = new Set<Started>();
/** Those that didn't end when they were killed, or couldn't be told apart: the next listener looks again. */
let stuck: Saved[] = [];
let file: string | undefined;
let written = "";
let timer: ReturnType<typeof setInterval> | undefined;

const savedOf = (run: Started): Saved => ({ leader: run.leader, own: [...run.own] });

function save(): void {
  if (!file) return;
  const agents = [...going].filter((run) => run.agent && run.own.size > 0).map(savedOf);
  const text = `${JSON.stringify([...stuck, ...agents])}\n`;
  if (text === written) return;
  try {
    const part = `${file}.${process.pid}.part`;
    writeFileSync(part, text, { mode: 0o600 });
    renameSync(part, file);
    written = text;
  } catch (error) {
    note(`Could not keep which runs are going: ${messageOf(error)}`);
  }
}

const isRunning = (child: Child | undefined): boolean =>
  child !== undefined && child.exitCode === null && child.signalCode === null;

/**
 * Brings a run's processes up to date with `rows`: those written down that
 * are still the same, their children, and whatever is in a group that one
 * of them leads. Says how many numbers are another program's by now.
 */
function follow(run: Started, rows: readonly Listed[]): number {
  const ours = new Map<number, string>();
  let strangers = 0;
  for (const row of rows) {
    const began = run.own.get(row.pid);
    if (began === row.started || (row.pid === run.leader && isRunning(run.child))) {
      ours.set(row.pid, row.started);
    } else if (began !== undefined) strangers += 1;
  }
  for (let before = -1; before !== ours.size; ) {
    before = ours.size;
    for (const row of rows) {
      if (ours.has(row.parent) || ours.has(row.group)) ours.set(row.pid, row.started);
    }
  }
  run.own = ours;
  return strangers;
}

/**
 * Writes down what every run has started: at each tick, as an agent starts
 * and as it exits. False when the processes can't be listed.
 */
export function lookNow(): boolean {
  if (going.size === 0) return true;
  const rows = processes();
  if (!rows) return false;
  for (const run of going) follow(run, rows);
  save();
  return true;
}

function signal(pid: number, name: NodeJS.Signals): void {
  try {
    process.kill(pid, name);
  } catch {
    // Gone since, or not this person's to signal.
  }
}

/** Whether something has the number `pid`; another person's process counts, though it can't be signalled. */
function taken(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: unknown }).code === "EPERM";
  }
}

const isThere = (run: Started): boolean => isRunning(run.child) || [...run.own.keys()].some(taken);

function sayLeft(strangers: number): void {
  if (strangers === 0) return;
  note(
    `Left alone what has the number of a run's process by now, but isn't it (${strangers} in all).`,
  );
}

/** Signals what is the run's at this moment; the whole group only while its leader is. */
function send(run: Started, name: NodeJS.Signals): void {
  const rows = processes();
  if (!rows) {
    // Nothing else can be told apart now, but Wake's own child still can.
    if (isRunning(run.child)) signal(-run.leader, name);
    return;
  }
  const strangers = follow(run, rows);
  sayLeft(strangers);
  const whole = run.own.has(run.leader);
  if (whole) signal(-run.leader, name);
  const group = new Set(rows.filter((row) => row.group === run.leader).map((row) => row.pid));
  for (const pid of run.own.keys()) if (!whole || !group.has(pid)) signal(pid, name);
}

async function end(run: Started): Promise<void> {
  const gone = async (until: () => number): Promise<void> => {
    while (isThere(run) && Date.now() < until()) await Bun.sleep(LOOK_MS);
  };
  send(run, "SIGTERM");
  await gone(() => run.killAt);
  // Twice: one may have started another just before it was killed.
  for (let i = 0; i < 2 && isThere(run); i += 1) {
    send(run, "SIGKILL");
    const last = Date.now() + LAST_MS / 2;
    await gone(() => last);
  }
  if (!isThere(run)) return;
  if (run.own.size > 0) stuck.push(savedOf(run));
  note(`A run left ${run.own.size || 1} of its processes, which Wake couldn't end.`);
}

/** Lets a run go: it is over, or what is left of it is left on purpose. */
export function forget(run: Started): void {
  going.delete(run);
  if (going.size === 0) {
    clearInterval(timer);
    timer = undefined;
  }
  save();
}

/** Ends all of a run, asked first and killed after `graceMs`; a second call can only shorten that. */
export function endRun(run: Started, graceMs: number = GRACE_MS): Promise<void> {
  run.killAt = Math.min(run.killAt, Date.now() + graceMs);
  run.ending ??= end(run).finally(() => forget(run));
  return run.ending;
}

/** Counts `child`, started `detached`, as going until it is ended or forgotten. */
export function goingOn(child: Child, agent: boolean): Started {
  const run: Started = {
    leader: child.pid,
    child,
    agent,
    own: new Map(),
    killAt: Number.POSITIVE_INFINITY,
  };
  going.add(run);
  if (!timer) {
    timer = setInterval(lookNow, SAMPLE_MS);
    timer.unref();
  }
  return run;
}

/** Ends every run that is going, one that starts meanwhile too: the listener stops, and its runs with it. */
export async function endAll(graceMs: number): Promise<void> {
  const last = Date.now() + graceMs + LAST_MS;
  while (going.size > 0 && Date.now() < last) {
    await Promise.all([...going].map((run) => endRun(run, graceMs)));
    await Bun.sleep(LOOK_MS);
  }
}

function readSaved(path: string): Saved[] {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    const isPair = (v: unknown): v is [number, string] =>
      Array.isArray(v) && Number.isInteger(v[0]) && v[0] > 1 && typeof v[1] === "string";
    return (Array.isArray(raw) ? raw : []).flatMap((one: Partial<Saved> | null) =>
      Number.isInteger(one?.leader) && Array.isArray(one?.own) && one.own.every(isPair)
        ? [{ leader: one.leader as number, own: one.own }]
        : [],
    );
  } catch {
    return [];
  }
}

/**
 * Keeps the agents that are going in `path`, and first ends those a listener
 * left there that died without ending them: nobody watches their time any
 * more. Only for the one listener (listener-lock.ts), which it never keeps
 * from starting. Says how many it ended.
 */
export async function endLeftovers(path: string): Promise<number> {
  file = path;
  written = "";
  const saved = readSaved(path);
  // On the file until each is dealt with, should this one die too.
  stuck = [...saved];
  if (saved.length === 0) return 0;
  const rows = processes();
  if (!rows) {
    note("Runs an earlier listener left can't be told apart, so Wake leaves them alone.");
    return 0;
  }
  const left: Started[] = [];
  let strangers = 0;
  for (const { leader, own } of saved) {
    const killAt = Number.POSITIVE_INFINITY;
    const run: Started = { leader, agent: true, own: new Map(own), killAt };
    strangers += follow(run, rows);
    if (run.own.size > 0) left.push(run);
  }
  sayLeft(strangers);
  await Promise.all(left.map((run) => endRun(run)));
  stuck = stuck.filter((one) => !saved.includes(one));
  save();
  return left.length;
}
