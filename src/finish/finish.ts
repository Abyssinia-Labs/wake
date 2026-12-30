// The end of a Codex run (WAK-35). Codex keeps git's folder read-only and
// has no network, so the run leaves its changes in the worktree and a
// message in `wake-commit.md`, and Wake commits, pushes and opens the pull
// request. The message is the run's word that there is something to commit:
// without one, what is in the worktree stays there, since it may be an
// earlier run's or the person's own.
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { cleanEnv } from "../commands/run-tools";
import type { Exec } from "../exec";
import { messageOf } from "../log";
import { type FenceRecord, findFence } from "../run-fence";
import { pushAfterRun, settingsHeld } from "../run-guard";
import { ghCall, Refused } from "../run-tools";
import { commitRun } from "./commit";
import { clearMessage, MESSAGE_FILE, type Message, messageOfRun, pullText } from "./message";
import { lastLine, openPrivateGit, spawn } from "./private-git";

export type Finished = {
  /** What Wake did, for the log. */
  lines: string[];
  /** Why the work isn't in a pull request, in words the app may show. */
  failed?: string;
};

/** The spec's limit on an outcome's reason. */
const MAX_REASON = 300;

type Committed = { files: number; message: Message | null };

async function commit(r: FenceRecord, wakeDir: string): Promise<Committed> {
  const held = await settingsHeld(r);
  if (held) throw new Refused(held);
  await mkdir(wakeDir, { recursive: true, mode: 0o700 });
  const p = await openPrivateGit(r, wakeDir);
  try {
    const own = (await p.git(["ls-files", "--", MESSAGE_FILE])).length > 0;
    if (own) throw new Refused(`the repository has a ${MESSAGE_FILE} of its own`);
    const message = await messageOfRun(r);
    if (!message) return { files: 0, message };
    return { files: await commitRun(r, p, message), message };
  } finally {
    await p.remove();
  }
}

const PULL = /^https:\/\/\S{1,300}$/;

/** Opens the branch's pull request unless one is open, and says which it is. */
async function openPull(
  r: FenceRecord,
  o: { message: Message; run: string; cwd: string },
): Promise<string> {
  if (!r.gh) throw new Error("gh isn't installed");
  // Away from the worktree: gh needn't read the branch's git settings at all.
  const at = { cwd: o.cwd, env: cleanEnv(r) };
  const listed = await spawn(
    [
      ...[r.gh, "pr", "list", "--repo", r.repo, "--head", r.branch, "--state", "open"],
      ...["--json", "url,isCrossRepository"],
    ],
    at,
  );
  if (listed.code !== 0) throw new Error(lastLine(listed.stderr) || "gh pr list failed");
  const pulls: unknown = JSON.parse(listed.stdout.toString("utf8"));
  // A fork's branch may have the same name.
  const open = (Array.isArray(pulls) ? pulls : []).find((one) => one?.isCrossRepository === false);
  if (open) return `its pull request is already open: ${open.url}`;
  const { args } = ghCall(r, [
    ...["pr", "create", "--title", o.message.title],
    ...["--body-file", "-"],
  ]);
  const made = await spawn(args, { ...at, stdin: pullText(o.message, o.run) });
  if (made.code !== 0) throw new Error(lastLine(made.stderr) || "gh pr create failed");
  const url = lastLine(made.stdout.toString("utf8"));
  return `opened the pull request${PULL.test(url) ? `: ${url}` : ""}`;
}

export async function finishCodexRun(
  run: Exec,
  fences: string,
  cwd: string,
  o: { ok: boolean; name: string },
): Promise<Finished> {
  const r = await findFence(fences, cwd);
  if (!r) return { lines: [] };
  const lines: string[] = [];
  const failed = (reason: string, why?: string): Finished => {
    lines.push(why ? `${reason} ${why}` : reason);
    return { lines, failed: reason.slice(0, MAX_REASON) };
  };
  const wakeDir = dirname(fences);
  let done: Committed = { files: 0, message: null };
  // A run that failed or was cut off may have left half a change.
  if (o.ok) {
    try {
      done = await commit(r, wakeDir);
    } catch (error) {
      return error instanceof Refused
        ? failed(
            `Wake didn't commit Codex's changes: ${error.message.replace(/\.$/, "")}. They are in its worktree.`,
          )
        : failed(
            "Wake couldn't commit Codex's changes; they are in its worktree.",
            messageOf(error),
          );
    }
    if (done.files > 0) {
      lines.push(`committed ${done.files} file${done.files === 1 ? "" : "s"} on ${r.branch}`);
    } else {
      lines.push(
        done.message
          ? "nothing had changed, so nothing to commit"
          : `no ${MESSAGE_FILE}, so nothing committed`,
      );
    }
  }
  const pushed = await pushAfterRun(run, r);
  if (pushed) lines.push(pushed.line);
  if (!done.message) return { lines };
  if (pushed?.ok === false) {
    return failed(`Codex's work is committed on ${r.branch}, but Wake couldn't push it.`);
  }
  if (pushed) {
    try {
      lines.push(await openPull(r, { message: done.message, run: o.name, cwd: wakeDir }));
    } catch (error) {
      return failed(
        `Wake pushed ${r.branch} but couldn't open its pull request.`,
        messageOf(error),
      );
    }
  }
  await clearMessage(r);
  return { lines };
}
