// The pull request for a commit Wake made and pushed.
import { cleanEnv, lastLine, spawn } from "../clean-git";
import { isRecord } from "../contract";
import { ghCall } from "../run-tools";
import { type Message, pullText } from "./message";
import type { Run } from "./private-git";

const PULL = /^https:\/\/\S{1,300}$/;

/** Opens the branch's pull request unless one is open or had this commit, and says which. */
export async function openPull(
  r: Run,
  o: { commit: string; message: Message; run: string; cwd: string; creating: () => void },
): Promise<string> {
  if (!r.gh) throw new Error("gh isn't installed");
  // Away from the worktree: gh needn't read the branch's git settings at all.
  const at = { cwd: o.cwd, env: cleanEnv(r), signal: r.signal };
  const listed = await spawn(
    [
      ...[r.gh, "pr", "list", "--repo", r.repo, "--head", r.branch, "--state", "all"],
      ...["--json", "url,state,headRefOid,isCrossRepository"],
    ],
    at,
  );
  if (listed.code !== 0) throw new Error(lastLine(listed.stderr) || "gh pr list failed");
  const pulls: unknown = JSON.parse(listed.stdout.toString("utf8"));
  const there = (Array.isArray(pulls) ? pulls : []).filter(isRecord).find(
    (one) =>
      // A fork's branch may have the same name.
      one.isCrossRepository === false && (one.state === "OPEN" || one.headRefOid === o.commit),
  );
  if (there) return `its pull request is already there: ${there.url}`;
  const { args } = ghCall(r, [
    ...["pr", "create", "--title", o.message.title],
    ...["--body-file", "-"],
  ]);
  r.signal?.throwIfAborted();
  o.creating();
  const made = await spawn(args, { ...at, stdin: pullText(o.message, o.run) });
  if (made.code !== 0) throw new Error(lastLine(made.stderr) || "gh pr create failed");
  const url = lastLine(made.stdout.toString("utf8"));
  return `opened the pull request${PULL.test(url) ? `: ${url}` : ""}`;
}
