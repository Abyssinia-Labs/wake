// Ending a program that runs too long, or that its owner stopped: asked
// first (SIGTERM), so it can end what it started itself; then, if it is
// still there, killed with everything below it. And never waited for
// longer than that: a child that keeps its output open would otherwise hold
// the run, and its slot, for good.

/** How long a program has to end by itself once asked. */
export const GRACE_MS = 10_000;
/** How long the output of a killed one may still take. */
const LAST_MS = 2_000;

export type Proc = {
  readonly pid: number;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  kill(signal?: NodeJS.Signals | number): void;
};

/** `work`'s answer, or `otherwise` once `ms` have gone; work that comes later is let go. */
export async function soon<T, U>(work: Promise<T>, ms: number, otherwise: U): Promise<T | U> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Late failures have nobody left to hear them.
  work.catch(() => undefined);
  const late = new Promise<U>((resolve) => {
    timer = setTimeout(() => resolve(otherwise), Math.max(0, ms));
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Every process below `pid`, by the system's own list. */
function below(pid: number): number[] {
  const listed = Bun.spawnSync(["ps", "-axo", "pid=,ppid="]).stdout.toString();
  const pairs = listed.split("\n").map((line) => line.trim().split(/\s+/).map(Number));
  const found: number[] = [];
  for (let next = [pid]; next.length > 0; ) {
    next = pairs.flatMap(([child, parent]) =>
      child !== undefined && parent !== undefined && next.includes(parent) ? [child] : [],
    );
    found.push(...next);
  }
  return found;
}

function killTree(proc: Proc): void {
  // Gone already: its number may be another program's by now.
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  for (const pid of [...below(proc.pid), proc.pid]) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // It ended in between.
    }
  }
}

/**
 * Waits for `finished`, and ends the program at `timeoutMs` or when `signal`
 * is aborted. `value` is null when it had to be left without an answer.
 */
export async function finishWithin<T>(
  proc: Proc,
  finished: Promise<T>,
  o: { timeoutMs: number; signal?: AbortSignal; graceMs?: number },
): Promise<{ value: T | null; timedOut: boolean }> {
  let timedOut = false;
  let leave: () => void = () => {};
  const left = new Promise<null>((resolve) => {
    leave = () => resolve(null);
  });
  let ending = false;
  const end = async (): Promise<void> => {
    if (ending) return;
    ending = true;
    proc.kill();
    const done = finished.then(() => true);
    if (await soon(done, o.graceMs ?? GRACE_MS, false)) return;
    killTree(proc);
    if (!(await soon(done, LAST_MS, false))) leave();
  };
  const ended = (): void => void end().catch(leave);
  const timer = setTimeout(() => {
    timedOut = true;
    ended();
  }, o.timeoutMs);
  if (o.signal?.aborted) ended();
  o.signal?.addEventListener("abort", ended, { once: true });
  try {
    return { value: await Promise.race([finished, left]), timedOut };
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener("abort", ended);
  }
}
