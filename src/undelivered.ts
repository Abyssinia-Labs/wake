// Commits an earlier run left on its branch that never reached GitHub, and
// that no later run, of any tool, may publish: a push that failed is a
// person's to finish, and the clone may lead to another repository by now
// (the third PR 80 review, item 1).
import { cleanGit, type GitAt } from "./clean-git";
import { Shareable } from "./errors";
import type { FenceRecord } from "./run-fence";

/** The last line of every commit Wake makes for a Codex run, which is how Wake knows one again. */
export const BY_CODEX = "Co-authored-by: Codex <noreply@openai.com>";

/** Why a run may not have the branch as it is, or its push go out; null when it may. */
export async function undelivered(
  r: GitAt & Pick<FenceRecord, "branch" | "repo">,
  /** The repository the last run in this worktree was for. */
  lastRepo?: string,
): Promise<string | null> {
  // The last `--`: git starts in the clone's git folder, where a branch is also a file's name.
  const lacking = [`refs/heads/${r.branch}`, "--not", "--remotes=origin", "--"];
  const made = ["--fixed-strings", `--grep=${BY_CODEX}`];
  // Commits a Claude Code or Cursor run left are its follow-up's to push, in the same repository.
  const moved = lastRepo !== undefined && lastRepo.toLowerCase() !== r.repo.toLowerCase();
  const found = await cleanGit(r, [
    ...["rev-list", "--max-count=1"],
    ...(moved ? [] : made),
    ...lacking,
  ]);
  if (!found) return null;
  const from = moved ? `, made for ${lastRepo}` : "";
  return `${r.branch} has a commit of an earlier run that never reached GitHub (${found.slice(0, 10)}${from}). Push it yourself or take it off the branch, then ask again.`;
}

export async function noneUndelivered(...o: Parameters<typeof undelivered>): Promise<void> {
  const why = await undelivered(...o);
  if (why) throw new Shareable(why);
}
