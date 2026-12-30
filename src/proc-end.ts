// Ending a program that runs too long, or that its owner stopped, with all
// it started (run-groups.ts): asked first, so it can put things in order,
// then killed. And never waited for longer than that: a child that keeps its
// output open would otherwise hold the run, and its slot, for good.
import { CannotList } from "./processes";
import { type Child, endRun, forget, GRACE_MS, goingOn, lookNow } from "./run-groups";

/** How long the output of a killed one may still take. */
const LAST_MS = 2_000;

/** `work`'s answer, or `otherwise` once `ms` have gone or `signal` is aborted; work that comes later is let go. */
export async function soon<T, U>(
  work: Promise<T>,
  ms: number,
  otherwise: U,
  signal?: AbortSignal,
): Promise<T | U> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop: (() => void) | undefined;
  // Late failures have nobody left to hear them.
  work.catch(() => undefined);
  const late = new Promise<U>((resolve) => {
    timer = setTimeout(() => resolve(otherwise), Math.max(0, ms));
    stop = () => resolve(otherwise);
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) stop();
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
    if (stop) signal?.removeEventListener("abort", stop);
  }
}

/**
 * Waits for `finished`, and ends the program at `timeoutMs` or when `signal`
 * is aborted, answering only once all of it is gone. It must have been
 * started `detached`, in a group of its own. `value` is null when it had to
 * be left without an answer.
 */
export async function finishWithin<T>(
  proc: Child & { readonly exited: Promise<unknown> },
  finished: Promise<T>,
  o: {
    timeoutMs: number;
    signal?: AbortSignal;
    graceMs?: number;
    /** An agent, which a listener that dies must not leave behind. */
    agent?: boolean;
    /** What it left running when it ended by itself is ended too; it goes on only where that can be known. */
    leaveNothing?: boolean;
  },
): Promise<{ value: T | null; timedOut: boolean }> {
  const run = goingOn(proc, o.agent ?? false);
  // Heard below, but not before the first look is over.
  finished.catch(() => undefined);
  let timedOut = false;
  let leave: () => void = () => {};
  const left = new Promise<null>((resolve) => {
    leave = () => resolve(null);
  });
  let ending: Promise<void> | undefined;
  const end = (): void => {
    ending ??= (async () => {
      await endRun(run, o.graceMs ?? GRACE_MS);
      const done = finished.then(() => true);
      if (!(await soon(done, LAST_MS, false))) leave();
    })().catch(leave);
  };
  // Its time and its stop come first: nothing after them that fails may leave it without.
  const timer = setTimeout(() => {
    timedOut = true;
    end();
  }, o.timeoutMs);
  o.signal?.addEventListener("abort", end, { once: true });
  try {
    if (o.signal?.aborted) end();
    let atExit: Promise<unknown> | undefined;
    if (o.agent) {
      const seen = lookNow();
      atExit = proc.exited.then(lookNow);
      atExit.catch(() => undefined);
      if (o.leaveNothing && !(await seen) && !ending) throw new CannotList();
    }
    // A listing taken while it ran may still be on its way, with children that are nobody's by now.
    const closed = finished.then(async (value) => {
      // How it went is settled: neither its time nor a stop can change it while this waits.
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", end);
      await atExit;
      return value;
    });
    const value = await Promise.race([closed, left]);
    if (o.leaveNothing) end();
    // The program itself may be gone long before the last thing it started.
    await ending;
    return { value, timedOut };
  } catch (error) {
    // Nobody waits for it any more, so it doesn't go on.
    end();
    await ending;
    throw error;
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener("abort", end);
    forget(run);
  }
}
