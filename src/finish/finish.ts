// The end of a Codex run (WAK-35). Codex keeps git's folder read-only and
// has no network, so the run leaves its changes in the worktree and a
// message in `wake-commit.md`, and Wake commits, pushes and opens the pull
// request. The message is the run's word that there is something to commit:
// without one, what is in the worktree stays there, since it may be an
// earlier run's or the person's own. A run that failed publishes nothing.
//
// What fails after the commit stays failed: the commit is on its branch in
// the worktree, a person takes it from there, and no later run publishes it.
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { type BranchWork, pushAddress, readWork, writeWork } from "../branch-work";
import { type Destination, openDestination } from "../destination";
import { messageOf } from "../log";
import { findFence, heldSettings } from "../run-fence";
import { Refused } from "../run-tools";
import { commitRun } from "./commit";
import { openPull } from "./deliver";
import {
  clearMessage,
  MESSAGE_FILE,
  type Message,
  messageOfRun,
  notTheRepositorys,
  quiet,
} from "./message";
import { openPrivateGit, type Run } from "./private-git";
import { withheld } from "./secrets";

export type Finished = {
  /** What Wake did, for the log. */
  lines: string[];
  /** Why the work isn't in a pull request, in words the app may show. */
  failed?: string;
  /** How far Wake got, in such words, for a run that was stopped meanwhile. */
  reached?: string;
};

type Made = { commit: string; message: Message; branch: BranchWork };

/** The spec's limit on an outcome's reason. */
const MAX_REASON = 300;

/** The branch's record, there and up to date, and one Wake can write; Refused otherwise. */
async function workOf(r: Run, wakeDir: string): Promise<BranchWork> {
  try {
    const work = await readWork(wakeDir, r);
    if (work?.repository === (await pushAddress(r))) {
      await writeWork(wakeDir, r, work);
      return work;
    }
  } catch {
    // As when there is none: without it, the next run couldn't tell what became of this one's commit.
  }
  throw new Refused("Wake can't read or write its record of which repository the branch is for");
}

/** The run's changes as a commit on its branch, with its message; null when there is nothing to commit. */
async function commit(r: Run, wakeDir: string, say: (line: string) => void): Promise<Made | null> {
  const said = await messageOfRun(r);
  if (!said) {
    say(`no ${MESSAGE_FILE} from this run, so nothing committed`);
    return null;
  }
  const { message, stamp } = said;
  const settings = await heldSettings(r);
  const branch = await workOf(r, wakeDir);
  await mkdir(wakeDir, { recursive: true, mode: 0o700 });
  const p = await openPrivateGit(r, wakeDir, settings);
  try {
    await notTheRepositorys(p);
    const made = await commitRun(r, p, message, branch.onGitHub);
    if (made) {
      say(`committed ${made.files} file${made.files === 1 ? "" : "s"} on ${r.branch}`);
    } else {
      say("nothing had changed, so nothing to commit");
    }
    // One left behind is known before the next run, and isn't taken for that run's.
    await clearMessage(r, stamp).catch(() => {});
    return made && { commit: made.commit, message, branch };
  } finally {
    await p.remove();
  }
}

export async function finishCodexRun(
  fences: string,
  cwd: string,
  o: { ok: boolean; name: string; signal?: AbortSignal },
): Promise<Finished> {
  const record = await findFence(fences, cwd);
  if (!record) return { lines: [] };
  if (!o.ok) return { lines: ["the run failed, so Wake committed and pushed nothing"] };
  const r: Run = { ...record, ...(o.signal ? { signal: o.signal } : {}) };
  const lines: string[] = [];
  const say = (line: string): void => void lines.push(withheld(line));
  let reached: string | undefined;
  const ended = (failed?: string): Finished => ({
    lines,
    ...(failed ? { failed } : {}),
    ...(reached ? { reached } : {}),
  });
  /** `reason` is for the app; an error's own words, which may name paths, are for the log. */
  const failed = (reason: string, error: unknown): Finished => {
    if (r.signal?.aborted) {
      say(`stopped. ${reached ?? "Wake had committed nothing."}`);
      return ended();
    }
    const why = error instanceof Refused ? error.message.replace(/\.$/, "") : null;
    const text = `${reason}: ${why ?? "git or GitHub failed, and Wake's log has the error"}.`;
    say(why === null ? `${text} ${messageOf(error)}` : text);
    return ended(quiet(withheld(text)).slice(0, MAX_REASON));
  };
  const wakeDir = dirname(fences);

  let work: Made | null;
  try {
    r.signal?.throwIfAborted();
    work = await commit(r, wakeDir, say);
  } catch (error) {
    return failed("Wake left Codex's changes uncommitted in the run's worktree", error);
  }
  if (!work) return ended();

  const made = `${work.commit.slice(0, 10)} on ${r.branch}`;
  reached = `Wake had committed ${made} in the run's worktree, and pushed nothing.`;
  let to: Destination | undefined;
  try {
    // Before it is tried: what ends here, a crash too, the next run hears of.
    await writeWork(wakeDir, r, { ...work.branch, undelivered: work.commit });
    to = await openDestination(r, wakeDir);
    await to.push(work.commit, () => {
      reached = `Wake was pushing ${made}, which may be on GitHub.`;
    });
  } catch (error) {
    say(`${work.commit} is in ${r.cwd}`);
    return failed(`Wake committed ${made} in the run's worktree but didn't push it`, error);
  } finally {
    await to?.remove();
  }
  say(`pushed ${r.branch}`);
  // Should this fail, the next run finds the commit on origin all the same.
  const { repository } = work.branch;
  await writeWork(wakeDir, r, { repository, onGitHub: work.commit }).catch(() => {});
  reached = `Wake had pushed ${made}, and opened no pull request.`;
  try {
    const creating = (): void => {
      reached = `Wake had pushed ${made}, and its pull request may be open.`;
    };
    const run = { ...r, defaultBranch: to.defaultBranch };
    say(await openPull(run, { ...work, run: o.name, cwd: wakeDir, creating }));
  } catch (error) {
    return failed(`Wake pushed ${made} but couldn't open its pull request`, error);
  }
  reached = `Wake had pushed ${made}, and its pull request is open.`;
  return ended();
}
