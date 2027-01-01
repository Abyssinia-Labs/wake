// Run worktrees that are finished with go (tidy.ts), and the folders Wake's
// own checks left: a while after the listener starts, then four times a day.
import type { Paths } from "./config";
import { type Exec, exec } from "./exec";
import { agentName } from "./herdr";
import { readHistory } from "./history";
import { messageOf, note } from "./log";
import { sweepFolders } from "./prove/places";
import { tidyWorktrees } from "./tidy";

const TIDY_FIRST_MS = 2 * 60_000;
const TIDY_MS = 6 * 60 * 60_000;

/** For one command: a fetch or a question that never ends would keep the listener from ever being idle. */
const COMMAND_MS = 10 * 60_000;
/** What `exec` exits with for a command it ended at its time. */
const TIMED_OUT = 124;

/** Whether the run's herdr tab is open; one that herdr doesn't tell about in time counts as open, so its folder stays. */
export async function mayBeOpen(run: Exec, name: string): Promise<boolean> {
  const { code } = await run(["herdr", "agent", "get", name]);
  return code === 0 || code === TIMED_OUT;
}

export type TidyOptions = {
  /** The folders of the runs that are going. */
  inUse: () => string[];
  isStopping: () => boolean;
  /** Told when a tidying is over. */
  onIdle: () => void;
};

export function keepTidy(p: Paths, o: TidyOptions): { readonly isIdle: boolean } {
  const bounded: Exec = (cmd, options) => exec(cmd, { timeoutMs: COMMAND_MS, ...options });
  let tidying = false;
  const tidy = async (): Promise<void> => {
    await sweepFolders(bounded, p.desks);
    const done = await tidyWorktrees(
      { paths: p, history: await readHistory(p.history), inUse: new Set(o.inUse()) },
      {
        exec: bounded,
        now: Date.now(),
        herdrOpen: (run) => mayBeOpen(bounded, agentName(run.ref, run.sessionId)),
        clones: p.clones,
        fences: p.fences,
      },
    );
    for (const { path, why } of done.removed) note(`Removed the worktree ${path}: ${why}.`);
  };
  const tidyNow = (): void => {
    // One at a time: passes that overlap would never leave it idle.
    if (o.isStopping() || tidying) return;
    tidying = true;
    void tidy()
      .catch((e) => note(`Could not tidy worktrees: ${messageOf(e)}`))
      .finally(() => {
        tidying = false;
        o.onIdle();
      });
  };
  setTimeout(tidyNow, TIDY_FIRST_MS);
  setInterval(tidyNow, TIDY_MS);
  return {
    get isIdle() {
      return !tidying;
    },
  };
}
