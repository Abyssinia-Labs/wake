// The end of a Codex run (WAK-35). Codex keeps git's folder read-only and
// has no network, so the run leaves its changes in the worktree and a
// message in `wake-commit.md`, and Wake commits, pushes and opens the pull
// request. The message is the run's word that there is something to commit:
// without one, what is in the worktree stays there, since it may be an
// earlier run's or the person's own. A run that failed publishes nothing.
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { destination } from "../destination";
import { messageOf } from "../log";
import { type FenceRecord, findFence, settingsHeld } from "../run-fence";
import { Refused } from "../run-tools";
import { commitRun, tip } from "./commit";
import { delivered, keep, openPull, push, type Undelivered, undelivered } from "./deliver";
import { clearMessage, MESSAGE_FILE, messageOfRun, quiet } from "./message";
import { openPrivateGit } from "./private-git";
import { withheld } from "./secrets";

export type Finished = {
  /** What Wake did, for the log. */
  lines: string[];
  /** Why the work isn't in a pull request, in words the app may show. */
  failed?: string;
};

/** The spec's limit on an outcome's reason. */
const MAX_REASON = 300;

/** The commit to deliver: this run's, or one an earlier delivery left; null when there is none. */
async function commit(
  r: FenceRecord,
  wakeDir: string,
  say: (line: string) => void,
): Promise<Undelivered | null> {
  const message = await messageOfRun(r);
  const kept = await undelivered(r, wakeDir);
  if (!message && !kept) {
    say(`no ${MESSAGE_FILE}, so nothing committed`);
    return null;
  }
  const held = await settingsHeld(r);
  if (held) throw new Refused(held);
  // Only while it is the branch's tip: what came after it isn't Wake's.
  const earlier = (await tip(r)) === kept?.commit ? kept : null;
  if (!message) return earlier;
  await mkdir(wakeDir, { recursive: true, mode: 0o700 });
  const p = await openPrivateGit(r, wakeDir);
  try {
    const own = (await p.git(["ls-files", "--", MESSAGE_FILE])).length > 0;
    if (own) throw new Refused(`the repository has a ${MESSAGE_FILE} of its own`);
    const made = await commitRun(r, p, message, earlier?.commit);
    if (made) {
      const work = { commit: made.commit, message };
      await keep(r, wakeDir, work);
      say(`committed ${made.files} file${made.files === 1 ? "" : "s"} on ${r.branch}`);
      await clearMessage(r);
      return work;
    }
    say("nothing had changed, so nothing to commit");
    await clearMessage(r);
    return earlier;
  } finally {
    await p.remove();
  }
}

export async function finishCodexRun(
  fences: string,
  cwd: string,
  o: { ok: boolean; name: string },
): Promise<Finished> {
  const r = await findFence(fences, cwd);
  if (!r) return { lines: [] };
  if (!o.ok) return { lines: ["the run failed, so Wake committed and pushed nothing"] };
  const lines: string[] = [];
  const say = (line: string): void => void lines.push(withheld(line));
  const failed = (reason: string, why?: string): Finished => {
    say(why ? `${reason} ${why}` : reason);
    return { lines, failed: quiet(withheld(reason)).slice(0, MAX_REASON) };
  };
  const wakeDir = dirname(fences);
  let work: Undelivered | null;
  try {
    work = await commit(r, wakeDir, say);
  } catch (error) {
    return error instanceof Refused
      ? failed(
          `Wake didn't commit Codex's changes: ${error.message.replace(/\.$/, "")}. They are in its worktree.`,
        )
      : failed("Wake couldn't commit Codex's changes; they are in its worktree.", messageOf(error));
  }
  if (!work) return { lines };
  const later = "Wake tries again after the branch's next successful run.";
  let to: FenceRecord;
  try {
    to = { ...r, defaultBranch: await destination(r) };
    await push(to, work.commit);
    say(`pushed ${r.branch}`);
  } catch (error) {
    return error instanceof Refused
      ? failed(
          `Codex's work is committed on ${r.branch}, but Wake didn't push it: ${error.message.replace(/\.$/, "")}. ${later}`,
        )
      : failed(
          `Codex's work is committed on ${r.branch}, but Wake couldn't push it. ${later}`,
          messageOf(error),
        );
  }
  try {
    say(await openPull(to, { work, run: o.name, cwd: wakeDir }));
  } catch (error) {
    return failed(
      `Wake pushed ${r.branch} but couldn't open its pull request. ${later}`,
      messageOf(error),
    );
  }
  await delivered(r, wakeDir);
  return { lines };
}
