// The worktree a fix works in (WAK-31). It ships what its branch holds, so
// the branch is either new, made at the version that broke, or exactly where
// this machine's own last attempt at the same incident left it. A branch
// someone else moved, one that was there before, or a folder with changes
// nobody committed is refused rather than looked into: the app names
// another branch.
import { readFile } from "node:fs/promises";
import { fetchOrigin, isAncestor, ORIGIN_HEADS, onOrigin, startsFrom } from "./commit";
import { writeJson } from "./config";
import { Shareable } from "./errors";
import { type Exec, git } from "./exec";
import { oneAtATime } from "./turns";
import {
  excludeWorktrees,
  exists,
  type Prepared,
  SAFE,
  sameCaseOnly,
  worktreePath,
} from "./worktree";
import { gitDirsOf } from "./worktree-pointers";

/** Where each fix this machine ran left its branch, by `tipKey`. One that can't be read knows none. */
async function tips(file: string): Promise<Record<string, unknown>> {
  try {
    const raw: unknown = JSON.parse(await readFile(file, "utf8"));
    return typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export type TipOf = { incident: string; repo: string; commit: string; branch: string };

function tipKey(o: TipOf): string {
  return [o.incident, o.repo.toLowerCase(), o.commit, o.branch].join(" ");
}

export async function tipOf(file: string, o: TipOf): Promise<string | null> {
  const tip = (await tips(file))[tipKey(o)];
  return typeof tip === "string" ? tip : null;
}

/** Keeps where a fix that just ended left its branch, for its second attempt. */
export async function rememberTip(run: Exec, clone: string, file: string, o: TipOf): Promise<void> {
  const tip = await git(run, ["rev-parse", "--verify", `refs/heads/${o.branch}`], clone);
  await oneAtATime(file, async () => {
    const entries = Object.entries({ ...(await tips(file)), [tipKey(o)]: tip });
    await writeJson(file, Object.fromEntries(entries.slice(-500)));
  });
}

async function refOf(run: Exec, clone: string, ref: string): Promise<string | null> {
  const found = await run(["git", "rev-parse", "--verify", "--quiet", ref], { cwd: clone });
  return found.code === 0 ? found.stdout.trim() : null;
}

function taken(branch: string, why: string): Shareable {
  return new Shareable(
    `The branch ${branch} ${why}, so Wake won't run the incident on it. Name another branch.`,
  );
}

/** Whether the worktree holds nothing but its commit, whatever its index was told to hide. */
async function isClean(run: Exec, clone: string, cwd: string): Promise<boolean> {
  const { gitDir } = await gitDirsOf(clone, cwd);
  const inTree = [...SAFE, "--git-dir", gitDir, "--work-tree", cwd];
  const status = [...inTree, "status", "--porcelain", "--untracked-files=all"];
  if ((await git(run, status, cwd)) !== "") return false;
  // Any mark but H is a file git was told not to look at (skip-worktree, assume-unchanged).
  const files = await git(run, [...inTree, "ls-files", "-v"], cwd);
  return files.split("\n").every((line) => line === "" || line.startsWith("H "));
}

export async function prepareFix(
  run: Exec,
  o: { clone: string; branch: string; root: string; commit: string; tip: string | null },
): Promise<Prepared> {
  const { clone, branch, commit } = o;
  const { defaultBranch } = await fetchOrigin(run, clone);
  await git(run, ["worktree", "prune"], clone);
  if (o.root.startsWith(`${clone}/`)) await excludeWorktrees(run, clone);
  if (branch.toLowerCase() === defaultBranch.toLowerCase()) {
    throw new Shareable(
      `Wake won't run on ${defaultBranch}, the default branch; a run needs a branch of its own.`,
    );
  }
  await onOrigin(run, clone, commit);
  await sameCaseOnly(run, clone, branch, ORIGIN_HEADS);
  const cwd = worktreePath(o.root, branch);
  const local = await refOf(run, clone, `refs/heads/${branch}`);
  const remote = await refOf(run, clone, `${ORIGIN_HEADS}${branch}`);
  const there = await exists(cwd);
  const add = [...SAFE, "worktree", "add", "--quiet"];

  if (!local && !remote) {
    if (there) throw taken(branch, "is new, and its folder is there already");
    await git(run, [...add, "--no-track", "-b", branch, cwd, commit], clone);
    return { cwd, defaultBranch, created: true };
  }
  // It must be this machine's own last attempt, to the commit; origin may be behind it.
  if (!local || local !== o.tip) throw taken(branch, "exists, and isn't as this machine left it");
  if (remote && !(await isAncestor(run, clone, remote, local))) {
    throw taken(branch, "has other work on origin");
  }
  if (!(await startsFrom(run, clone, { tip: local, commit, defaultBranch }))) {
    throw taken(branch, `isn't ${commit} with only the fix on top`);
  }
  if (!there) {
    await git(run, [...add, cwd, branch], clone);
    return { cwd, defaultBranch };
  }
  const { gitDir } = await gitDirsOf(clone, cwd);
  if (
    (await git(run, ["--git-dir", gitDir, "symbolic-ref", "HEAD"], clone)) !==
    `refs/heads/${branch}`
  ) {
    throw taken(branch, "isn't the one its folder is on");
  }
  if (!(await isClean(run, clone, cwd))) throw taken(branch, "has changes nobody committed");
  return { cwd, defaultBranch };
}
