// Run worktrees that are finished with go (tidy.ts), and the folders Wake's
// own checks left: a while after the listener starts, then four times a day.
import type { Paths } from "./config";
import { exec } from "./exec";
import { agentName, agentOpen } from "./herdr";
import { readHistory } from "./history";
import { messageOf, note } from "./log";
import { sweepFolders } from "./prove/places";
import { tidyWorktrees } from "./tidy";

const TIDY_FIRST_MS = 2 * 60_000;
const TIDY_MS = 6 * 60 * 60_000;

/** `inUse`: the folders of the runs that are going. */
export function keepTidy(p: Paths, inUse: () => string[]): { readonly isIdle: boolean } {
  let tidying = 0;
  const tidy = async (): Promise<void> => {
    await sweepFolders(exec, p.desks);
    const done = await tidyWorktrees(
      { paths: p, history: await readHistory(p.history), inUse: new Set(inUse()) },
      {
        exec,
        now: Date.now(),
        herdrOpen: (run) => agentOpen(exec, agentName(run.ref, run.sessionId)),
        clones: p.clones,
        fences: p.fences,
      },
    );
    for (const { path, why } of done.removed) note(`Removed the worktree ${path}: ${why}.`);
  };
  const tidyNow = (): void => {
    tidying += 1;
    void tidy()
      .catch((e) => note(`Could not tidy worktrees: ${messageOf(e)}`))
      .finally(() => {
        tidying -= 1;
      });
  };
  setTimeout(tidyNow, TIDY_FIRST_MS);
  setInterval(tidyNow, TIDY_MS);
  return {
    get isIdle() {
      return tidying === 0;
    },
  };
}
