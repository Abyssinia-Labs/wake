// Ending a program that runs too long, or that its owner stopped, with all
// it started (run-groups.ts): asked first, so it can put things in order,
// then killed. And never waited for longer than that: a child that keeps its
// output open would otherwise hold the run, and its slot, for good.
import { endGroup, GRACE_MS, goingOn, groupLives } from "./run-groups";

/** How long the output of a killed one may still take. */
const LAST_MS = 2_000;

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

/**
 * Waits for `finished`, and ends the program at `timeoutMs` or when `signal`
 * is aborted, answering only once all of it is gone. It must have been
 * started `detached`, in a group of its own. `value` is null when it had to
 * be left without an answer.
 */
export async function finishWithin<T>(
  proc: { readonly pid: number },
  finished: Promise<T>,
  o: {
    timeoutMs: number;
    signal?: AbortSignal;
    graceMs?: number;
    /** An agent, which a listener that dies must not leave behind. */
    agent?: boolean;
    /** What it left running when it ended by itself is ended too. */
    leaveNothing?: boolean;
  },
): Promise<{ value: T | null; timedOut: boolean }> {
  const over = goingOn(proc.pid, o.agent ?? false);
  let timedOut = false;
  let leave: () => void = () => {};
  const left = new Promise<null>((resolve) => {
    leave = () => resolve(null);
  });
  let ending: Promise<void> | undefined;
  const end = (): void => {
    ending ??= (async () => {
      await endGroup(proc.pid, o.graceMs ?? GRACE_MS);
      const done = finished.then(() => true);
      if (!(await soon(done, LAST_MS, false))) leave();
    })().catch(leave);
  };
  const timer = setTimeout(() => {
    timedOut = true;
    end();
  }, o.timeoutMs);
  if (o.signal?.aborted) end();
  o.signal?.addEventListener("abort", end, { once: true });
  try {
    const value = await Promise.race([finished, left]);
    if (o.leaveNothing && groupLives(proc.pid)) end();
    // The program itself may be gone long before the last thing it started.
    await ending;
    return { value, timedOut };
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener("abort", end);
    over();
  }
}
