// Which repository a branch's work belongs to, and the commit a failed
// delivery left on it. A clone can be pointed at another repository between
// two runs, its worktree made again elsewhere, and a merge can leave commits
// on no branch of GitHub; the history tells none of these apart. So Wake
// keeps a record per clone and branch (the fourth PR 80 review).
import { createHash } from "node:crypto";
import { join } from "node:path";
import { cleanGit, type GitAt } from "./clean-git";
import { writeJson } from "./config";
import { githubRepo } from "./destination";
import { Shareable } from "./errors";
import { fileIfAny } from "./read-file";
import type { FenceRecord } from "./run-fence";
import { hasChanges } from "./worktree-remove";

export type BranchWork = {
  /** Where the branch is pushed: `owner/name` on GitHub, or the address itself elsewhere. */
  repository: string;
  /** A commit Wake made and couldn't push. */
  undelivered?: string;
  /** The last commit of the branch Wake knows was there, also once it is merged and deleted. */
  onGitHub?: string;
};

type Branch = GitAt & Pick<FenceRecord, "branch">;

function fileFor(wakeDir: string, r: Branch): string {
  const key = createHash("sha256").update(`${r.commonDir}#${r.branch}`).digest("hex");
  return join(wakeDir, "work", `${key.slice(0, 32)}.json`);
}

/** The branch's record, or null when it has none; an error when it can't be read. */
export async function readWork(wakeDir: string, r: Branch): Promise<BranchWork | null> {
  const text = await fileIfAny(fileFor(wakeDir, r));
  if (text === null) return null;
  const v: unknown = JSON.parse(text.toString("utf8"));
  const { repository, undelivered, onGitHub } = (v ?? {}) as Record<string, unknown>;
  const optional = (one: unknown): one is string | undefined =>
    one === undefined || typeof one === "string";
  if (typeof repository !== "string" || !optional(undelivered) || !optional(onGitHub)) {
    throw new Error("a branch's record isn't one");
  }
  return {
    repository,
    ...(undelivered ? { undelivered } : {}),
    ...(onGitHub ? { onGitHub } : {}),
  };
}

export async function writeWork(wakeDir: string, r: Branch, work: BranchWork): Promise<void> {
  await writeJson(fileFor(wakeDir, r), work);
}

/** Where git pushes the clone's branches now; never with a name or token in it. */
export async function pushAddress(r: GitAt): Promise<string> {
  const url = (await cleanGit(r, ["remote", "get-url", "--push", "--all", "origin"])) ?? "";
  const bare = url.replace(/\/\/[^/@?#]*@/g, "//");
  return githubRepo(url) ?? githubRepo(bare) ?? bare;
}

/** The branch's commits that no branch of origin has. */
async function lacking(r: Branch): Promise<string[]> {
  // The last `--`: git starts in the clone's git folder, where a branch is also a file's name.
  const args = ["rev-list", `refs/heads/${r.branch}`, "--not", "--remotes=origin", "--"];
  return ((await cleanGit(r, args)) ?? "").split("\n").filter(Boolean);
}

/** Why the branch's undelivered commit keeps a run off it; null once it is pushed or gone. */
export async function stuck(r: Branch, work: BranchWork | null): Promise<string | null> {
  const commit = work?.undelivered;
  if (!commit || !(await lacking(r)).includes(commit)) return null;
  return `${r.branch} has a commit of an earlier run that Wake couldn't push (${commit.slice(0, 10)}). Push it yourself or take it off the branch, then ask again.`;
}

/** An address as the app may show it: nothing of this machine. */
const shown = (address: string): string =>
  /^[\w.-]+\/[\w.-]+$/.test(address) ? address : "an address outside GitHub";

/**
 * Notes at a run's start, whatever its tool, where the branch's work
 * belongs; Shareable when it has unfinished work for another repository, or
 * a commit Wake couldn't deliver. A record that can't be read or written
 * stops only what needs it: Wake's own commit for Codex (finish/finish.ts).
 */
export async function startWork(wakeDir: string, r: Branch, cwd: string): Promise<void> {
  const repository = await pushAddress(r);
  let known: BranchWork | null;
  try {
    known = await readWork(wakeDir, r);
  } catch {
    return;
  }
  const moved = known !== null && known.repository !== repository;
  if (known && moved) {
    // All of the new remote's branches, whatever the clone fetches by itself:
    // what is left of the old one's would pass for the new one's.
    const every = "+refs/heads/*:refs/remotes/origin/*";
    await cleanGit(r, ["fetch", "--quiet", "--prune", "--no-recurse-submodules", "origin", every]);
    if ((await lacking(r)).length > 0 || (await hasChanges(r, cwd))) {
      throw new Shareable(
        `${r.branch} has unfinished work for ${shown(known.repository)}, but the clone now pushes to ${shown(repository)}. Push or remove that work yourself, or point origin back, then ask again.`,
      );
    }
  }
  const why = moved ? null : await stuck(r, known);
  if (why) throw new Shareable(why);
  const there = await cleanGit(r, [
    ...["rev-parse", "-q", "--verify"],
    `refs/remotes/origin/${r.branch}`,
  ]);
  const onGitHub = there || (moved ? undefined : known?.onGitHub);
  await writeWork(wakeDir, r, { repository, ...(onGitHub ? { onGitHub } : {}) }).catch(() => {});
}
