// The processes a run is made of. Wake starts each agent in a process group
// of its own, so it can end all of it at once, whether the agent is still
// there or not: a child that ignored its parent's end, or outlived it, would
// go on working after the run's time was up. An agent also starts commands in
// groups of their own, so those below it are looked up as well.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { uptime } from "node:os";
import { note } from "./log";

/** How long a group has to end by itself once asked, and once killed. */
export const GRACE_MS = 10_000;
const LAST_MS = 2_000;
const LOOK_MS = 100;

type Row = { pid: number; parent: number; group: number; started: string };

/** Every process of this machine's, by the system's own list. */
function processes(): Row[] {
  const listed = Bun.spawnSync(["ps", "-axo", "pid=,ppid=,pgid=,lstart="], {
    env: { ...process.env, LC_ALL: "C" },
  });
  return listed.stdout
    .toString()
    .split("\n")
    .flatMap((line) => {
      const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S.*?)\s*$/);
      return match
        ? [
            {
              pid: Number(match[1]),
              parent: Number(match[2]),
              group: Number(match[3]),
              started: match[4] ?? "",
            },
          ]
        : [];
    });
}

function signal(pid: number, name: NodeJS.Signals | 0): boolean {
  try {
    process.kill(pid, name);
    return true;
  } catch {
    // Gone, or no process of this person's.
    return false;
  }
}

/** Ends the group `leader` began, and whatever was started below it: asked first, then killed. */
export async function endGroup(leader: number, graceMs: number = GRACE_MS): Promise<void> {
  /** Those seen, with when each began: a number alone may be another program's by the time it is killed. */
  const family = new Map<number, string>();
  const look = (): Row[] => {
    const rows = processes();
    const mine = rows.filter((row) => row.group === leader || family.get(row.pid) === row.started);
    for (let next = mine; next.length > 0; ) {
      next = rows.filter(
        (row) => !mine.includes(row) && next.some((parent) => parent.pid === row.parent),
      );
      mine.push(...next);
    }
    for (const row of mine) family.set(row.pid, row.started);
    return mine;
  };
  const send = (name: NodeJS.Signals): void => {
    const now = look();
    signal(-leader, name);
    for (const row of now) if (row.group !== leader) signal(row.pid, name);
  };
  const gone = async (ms: number): Promise<boolean> => {
    for (const end = Date.now() + ms; ; await Bun.sleep(LOOK_MS)) {
      if (!signal(-leader, 0) && ![...family.keys()].some((pid) => signal(pid, 0))) return true;
      if (Date.now() >= end) return false;
    }
  };
  send("SIGTERM");
  if (await gone(graceMs)) return;
  send("SIGKILL");
  await gone(LAST_MS);
}

/** Whether anything of the group `leader` began is still there. */
export function groupLives(leader: number): boolean {
  return signal(-leader, 0);
}

type Kept = { pid: number; started: string; at: number };
/** The groups of this process's own that are going, agents' and commands' alike. */
const going = new Set<number>();
const agents = new Map<number, Kept>();
let file: string | undefined;

function keep(): void {
  if (!file) return;
  try {
    const part = `${file}.${process.pid}.part`;
    writeFileSync(part, `${JSON.stringify([...agents.values()])}\n`, { mode: 0o600 });
    renameSync(part, file);
  } catch (error) {
    note(`Could not keep which runs are going: ${String(error)}`);
  }
}

/** Counts a group as going until the answer is called; an agent's is kept in the file too. */
export function goingOn(leader: number, agent: boolean): () => void {
  going.add(leader);
  if (agent && file) {
    const started = processes().find((row) => row.pid === leader)?.started;
    if (started) agents.set(leader, { pid: leader, started, at: Date.now() });
    keep();
  }
  return () => {
    going.delete(leader);
    if (agents.delete(leader)) keep();
  };
}

/** Ends every group that is going, one that starts meanwhile too: the listener stops, and its runs with it. */
export async function endAll(graceMs: number): Promise<void> {
  const end = Date.now() + graceMs + LAST_MS;
  while (going.size > 0 && Date.now() < end) {
    await Promise.all([...going].map((leader) => endGroup(leader, graceMs)));
    await Bun.sleep(LOOK_MS);
  }
}

/**
 * Keeps the agents that are going in `path`, and first ends those a listener
 * left there that died without ending them: nobody watches their time any
 * more. Only for the one listener (listener-lock.ts). A number is an agent's
 * still only when the process with it began when the agent did, or is gone
 * with the rest of its group left; none of them outlives a restart of the
 * machine.
 */
export async function endLeftovers(path: string): Promise<number> {
  file = path;
  let kept: unknown;
  try {
    kept = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return 0;
  }
  const booted = Date.now() - uptime() * 1000;
  const rows = processes();
  const left = (Array.isArray(kept) ? (kept as Partial<Kept>[]) : []).flatMap((one) => {
    const { pid, started, at } = one ?? {};
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid < 2) return [];
    if (typeof at !== "number" || at < booted) return [];
    const leader = rows.find((row) => row.pid === pid);
    if (leader ? leader.started !== started : !rows.some((row) => row.group === pid)) return [];
    return [pid];
  });
  await Promise.all(left.map((leader) => endGroup(leader)));
  keep();
  return left.length;
}
