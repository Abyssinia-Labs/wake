// Looking for changes in a run's worktree, and removing it. Both make git
// read the files the run left, and a `.gitattributes` among them can name
// any filter the person has set up: plain git would run it here, outside
// every sandbox, on a change Wake had refused to commit for that very
// reason (the second PR 80 review, item 5). So every filter is off, and
// git's environment is Wake's own.
import { cleanGit, type GitAt } from "./clean-git";
import type { GitDirs } from "./worktree-pointers";

/** Git for those folders as the listener has it. */
export function gitAt(dirs: GitDirs): GitAt {
  const xdg = process.env.XDG_CONFIG_HOME;
  return {
    gitDir: dirs.gitDir,
    commonDir: dirs.commonDir,
    git: Bun.which("git") ?? "/usr/bin/git",
    path: process.env.PATH ?? "/usr/bin:/bin",
    ...(xdg ? { xdg } : {}),
  };
}

/** Settings that turn off every filter the clone or the person has. */
async function noFilters(at: GitAt): Promise<string[]> {
  const listed = await cleanGit(at, [
    "config",
    "--null",
    "--name-only",
    "--get-regexp",
    "^filter\\.",
  ]);
  const names = new Set(
    (listed ?? "").split("\0").map((key) => key.slice(0, key.lastIndexOf("."))),
  );
  names.delete("");
  return [...names].flatMap((name) => {
    // `-c` would read the name as ending there.
    if (name.includes("=")) throw new Error("a git filter has a name Wake can't turn off");
    const off = ["clean=", "smudge=", "process=", "required=false"];
    return off.flatMap((one) => ["-c", `${name}.${one}`]);
  });
}

/** Whether the worktree has changes no commit has. */
export async function hasChanges(dirs: GitDirs, path: string): Promise<boolean> {
  const at = gitAt(dirs);
  // Not into submodules, where git runs with that repository's settings; git
  // refuses to remove a worktree that has any.
  // New files too, whatever `status.showUntrackedFiles` says.
  const status = ["status", "--porcelain", "--ignore-submodules=all", "--untracked-files=normal"];
  return (await cleanGit(at, ["--work-tree", path, ...(await noFilters(at)), ...status])) !== "";
}

/** Removes the worktree: git looks once more, and refuses one with changes unless they are to go too. */
export async function removeWorktree(dirs: GitDirs, path: string, dirty = false): Promise<void> {
  const off = await noFilters(gitAt(dirs));
  // From the clone's side: git won't remove the worktree it is in.
  const at = gitAt({ ...dirs, gitDir: dirs.commonDir });
  if (
    (await cleanGit(at, [...off, "worktree", "remove", ...(dirty ? ["--force"] : []), path])) ===
    null
  ) {
    throw new Error("git worktree remove failed");
  }
}
