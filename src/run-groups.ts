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
import { LIST_MS, type Look, processes } from "./processes";

/** How long a run's processes have to end by themselves once asked. */
export const GRACE_MS = 10_000;
/** How long they may take to be gone once killed, both tries together. */
const LAST_MS = 2_000;
const LOOK_MS = 100;
const SAMPLE_MS = 3_000;
/**
 * How long a process counts as the one written down without a new listing,
 * for when `ps` fails: no number is used again that soon, since every other
 * comes first.
 */
const SURE_MS = 10_000;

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
  /** When they were last known to be those, and not others with their numbers. */
  sureAt: number;
  /** When asking is over and killing begins. */
  killAt: number;
  ending?: Promise<void>;
};
type Saved = { leader: number; own: [number, string][] };

/** The agents and commands of this process's that are going. */
const going = new Set<Started>();
/** Those that didn't end when they were killed, or couldn't be told apart: they stay in the file for the next listener. */
let stuck: Saved[] = [];
let file: string | undefined;
let written = "";
/** Said once until it works again. */
let unsaved = false;
/** The listener stops: nothing starts any more. */
let closed = false;
let timer: ReturnType<typeof setInterval> | undefined;

const savedOf = (run: Started): Saved => ({ leader: run.leader, own: [...run.own] });

/** Brings the file up to date; false when it couldn't be, and stays as it was. */
function save(): boolean {
  if (!file) return true;
  const agents = [...going].filter((run) => run.agent && run.own.size > 0).map(savedOf);
  const text = `${JSON.stringify([...stuck, ...agents])}\n`;
  if (text === written) return true;
  try {
    const part = `${file}.${process.pid}.part`;
    writeFileSync(part, text, { mode: 0o600 });
    renameSync(part, file);
    written = text;
    unsaved = false;
  } catch (error) {
    if (!unsaved) {
      note(
        `Could not keep which runs are going, so what an earlier listener left stays: ${messageOf(error)}`,
      );
    }
    unsaved = true;
  }
  return !unsaved;
}

const isRunning = (child: Child | undefined): boolean =>
  child !== undefined && child.exitCode === null && child.signalCode === null;

/**
 * Brings a run's processes up to date with a listing: those written down that
 * are still the same, their children, and whatever is in a group that one
 * of them leads. It counts for when it was taken: `led` is whether the run's
 * own program was running as it was asked for, gone since or not. Says how
 * many numbers are another program's by now.
 */
function follow(run: Started, { at, rows }: Look, led: boolean): number {
  const ours = new Map<number, string>();
  let strangers = 0;
  for (const row of rows) {
    const began = run.own.get(row.pid);
    if (began === row.started || (led && row.pid === run.leader)) {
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
  run.sureAt = at;
  return strangers;
}

/**
 * Writes down what every run has started: at each tick, as an agent starts
 * and as it exits. False when the processes can't be listed.
 */
export async function lookNow(): Promise<boolean> {
  // Only those there now: a listing says nothing of one that starts after it began.
  const runs = [...going].map((run) => ({ run, led: isRunning(run.child) }));
  if (runs.length === 0) return true;
  const look = await processes();
  if (!look) return false;
  for (const { run, led } of runs) follow(run, look, led);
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

/**
 * Whether anything of the run's is there. A number nothing has any more is
 * dropped: whoever has it next is a stranger. One that was never free since
 * the last time is still the run's, so asking often keeps them sure.
 */
function isThere(run: Started): boolean {
  for (const pid of run.own.keys()) if (!taken(pid)) run.own.delete(pid);
  if (Date.now() - run.sureAt < SURE_MS) run.sureAt = Date.now();
  return isRunning(run.child) || run.own.size > 0;
}

function sayLeft(strangers: number): void {
  if (strangers === 0) return;
  note(
    `Left alone what has the number of a run's process by now, but isn't it (${strangers} in all).`,
  );
}

/**
 * Signals what is the run's at this moment; the whole group only while its
 * leader is. Waits for a listing no longer than processes.ts does, and
 * without one goes by what is written down, while that is sure. False when
 * nothing may be signalled.
 */
async function send(run: Started, name: NodeJS.Signals): Promise<boolean> {
  const led = isRunning(run.child);
  const look = await processes();
  if (look) sayLeft(follow(run, look, led));
  // Before anything is signalled, this listing or not: a listener that dies here leaves the next one all of it.
  // What an earlier one left is known nowhere else; a run of this one's own is, and ends all the same.
  if (!save() && !run.child) return false;
  isThere(run);
  const sure = Date.now() - run.sureAt < SURE_MS;
  const whole = isRunning(run.child) || (sure && run.own.has(run.leader));
  if (whole) signal(-run.leader, name);
  if (!sure) return true;
  const group = new Set(look?.rows.filter((row) => row.group === run.leader).map((row) => row.pid));
  for (const pid of run.own.keys()) {
    if (pid !== run.leader && !(whole && group.has(pid))) signal(pid, name);
  }
  return true;
}

async function end(run: Started): Promise<void> {
  const gone = async (until: () => number): Promise<void> => {
    while (isThere(run) && Date.now() < until()) await Bun.sleep(LOOK_MS);
  };
  if (!(await send(run, "SIGTERM"))) {
    stuck.push(savedOf(run));
    return;
  }
  await gone(() => run.killAt);
  // Twice: one may have started another just before it was killed.
  for (let i = 0; i < 2 && isThere(run); i += 1) {
    if (!(await send(run, "SIGKILL"))) break;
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

function begin(leader: number, agent: boolean, own: Started["own"], child?: Child): Started {
  const killAt = Number.POSITIVE_INFINITY;
  const run: Started = { leader, agent, own, sureAt: 0, killAt, ...(child ? { child } : {}) };
  going.add(run);
  if (!timer) {
    timer = setInterval(lookNow, SAMPLE_MS);
    timer.unref();
  }
  return run;
}

/** Counts `child`, started `detached`, as going until it is ended or forgotten. */
export const goingOn = (child: Child, agent: boolean): Started =>
  begin(child.pid, agent, new Map(), child);

/** Asked right before anything is started, with nothing awaited in between. */
export const isClosed = (): boolean => closed;

/** Ends every run that is going, and lets none start from here on: the listener stops, and its runs with it. */
export async function endAll(graceMs: number): Promise<void> {
  closed = true;
  // Each of the two times it kills may wait for a listing.
  const last = Date.now() + graceMs + LAST_MS + 2 * LIST_MS;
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
  closed = false;
  written = "";
  stuck = [];
  const saved = readSaved(path);
  if (saved.length === 0) return 0;
  const look = await processes();
  if (!look) {
    stuck = saved;
    note("Runs an earlier listener left can't be told apart, so Wake leaves them alone.");
    return 0;
  }
  // Each stays in the file until all of it is gone, or is others' by now.
  const runs = saved.map(({ leader, own }) => begin(leader, true, new Map(own)));
  sayLeft(runs.reduce((sum, run) => sum + follow(run, look, false), 0));
  const left = runs.filter((run) => run.own.size > 0);
  await Promise.all(runs.map((run) => (left.includes(run) ? endRun(run) : forget(run))));
  return left.length - stuck.length;
}
