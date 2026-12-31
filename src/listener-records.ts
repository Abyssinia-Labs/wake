// What the listener writes down of each run, beside its state: the history
// `wakectl open` finds a run in by name, and its steps for a program that
// shows them. None of it may fail a run, and the listener doesn't start
// again as a newer version while any is being written (renewal.ts).
import { activityIn } from "./activity";
import { recordAsked } from "./asked";
import type { Paths } from "./config";
import { type RunRecord, readHistory, recordRun } from "./history";
import { messageOf, note } from "./log";

export type Records = {
  /** Kept by name, after the run is gone from the state. */
  keep: (run: RunRecord) => void;
  /** The same for a run that ended; an older run's steps go when the history lets it go. */
  end: (run: RunRecord) => void;
  step: (app: string, summons: string, line: string) => void;
  /** Which repositories an app asks for, so setup offers those first. */
  asked: (domain: string, repos: string[]) => void;
  readonly isIdle: boolean;
};

/** `onIdle` is told when the last of them is written. */
export function listenerRecords(
  p: Pick<Paths, "history" | "activity" | "asked">,
  onIdle: () => void,
): Records {
  const activity = activityIn(p.activity);
  let writing = 0;
  const write = async (work: () => Promise<unknown>, failed: string): Promise<void> => {
    writing += 1;
    try {
      await work();
    } catch (e) {
      note(`${failed}: ${messageOf(e)}`);
    } finally {
      writing -= 1;
      if (writing === 0) onIdle();
    }
  };
  const keep = (run: RunRecord): Promise<void> =>
    write(() => recordRun(p.history, run), "Could not record the run");
  return {
    keep: (run) => void keep(run),
    end: (run) =>
      void write(async () => {
        await keep(run);
        await activity.prune(await readHistory(p.history));
      }, "Could not prune run steps"),
    step: (app, summons, line) =>
      void write(() => activity.append(app, summons, line), `Could not keep a step of ${summons}`),
    asked: (domain, repos) =>
      void write(
        () => recordAsked(p.asked, domain, repos),
        "Could not record the repositories asked for",
      ),
    get isIdle() {
      return writing === 0;
    },
  };
}
