// Tidying run worktrees (the owner's call, 2026-10-25): the listener removes
// the ones Wake made once they are finished with, so a clone's worktrees
// folder doesn't keep every ticket ever run. Work is never lost: a worktree
// with uncommitted changes stays, and so does one whose commits are on no
// remote and in no merged pull request. One a run is in stays, one a herdr
// tab still shows, and one a follow-up may still continue (run.ts).
import { stat } from "node:fs/promises";
import { checkClone } from "./clone-guard";
import { untrustCodexFolder } from "./codex-trust";
import type { Paths } from "./config";
import { type Exec, git, gitOk } from "./exec";
import type { RunRecord } from "./history";
import { messageOf } from "./log";
import { forgetWorktree, madeWorktrees, onDesk, removeDesk } from "./made";
import { findFence } from "./run-fence";
import { SAFE } from "./worktree";
import { cloneOf, type GitDirs, gitDirsOf, pointersHold } from "./worktree-pointers";

/** A merged branch's worktree goes a day after its last run; a pushed one, a week. */
export const MERGED_HOURS = 24;
export const IDLE_DAYS = 7;
const HOUR = 60 * 60_000;

export type Tidied = {
  removed: { path: string; why: string }[];
  kept: { path: string; why: string }[];
};

export type TidyDeps = {
  exec: Exec;
  now: number;
  /** Whether a run's herdr tab is still open, its session on screen. */
  herdrOpen: (run: RunRecord) => Promise<boolean>;
  /** Each clone's git settings that can run a command, as Wake first saw them (clone-guard.ts). */
  clones?: string;
  /** The runs' records, which say each worktree's git folders (run-fence.ts). */
  fences?: string;
};

/** The latest run in a folder, and when it last did anything. */
function lastIn(history: readonly RunRecord[], path: string): RunRecord | undefined {
  return [...history].reverse().find((run) => run.cwd === path);
}

/** Is everything the worktree holds in its repository's default branch, or in a merged pull request? */
async function merged(
  run: Exec,
  inTree: (args: string[]) => string[],
  path: string,
  repo: string,
  branch: string,
  base: string | null,
): Promise<"ancestor" | "pull" | null> {
  if (base && (await gitOk(run, inTree(["merge-base", "--is-ancestor", "HEAD", base]), path)))
    return "ancestor";
  // A squash merge leaves the branch's commits out of the default branch: ask
  // GitHub whether a merged pull request had exactly this head.
  const pulls = await run(
    [
      "gh",
      "pr",
      "list",
      "--head",
      branch,
      "--state",
      "merged",
      "--json",
      "headRefOid",
      "--limit",
      "1",
    ],
    // From the clone, whose settings are checked, never the worktree's .git.
    { cwd: repo },
  );
  if (pulls.code !== 0) return null;
  try {
    const head = await git(run, inTree(["rev-parse", "HEAD"]), path);
    const list: unknown = JSON.parse(pulls.stdout);
    return Array.isArray(list) &&
      list.some(
        (pr) =>
          typeof pr === "object" && pr !== null && "headRefOid" in pr && pr.headRefOid === head,
      )
      ? "pull"
      : null;
  } catch {
    return null;
  }
}

/**
 * The worktree's git folders, as its clone knows them, once the clone's
 * settings are checked; or why tidy leaves it. The clone is the fence
 * record's, or the folder a Claude Code worktree sits in.
 */
async function trustedDirs(path: string, deps: TidyDeps): Promise<GitDirs | string> {
  try {
    const record = deps.fences ? await findFence(deps.fences, path) : null;
    let dirs: GitDirs;
    if (record) {
      await pointersHold(record);
      dirs = record;
    } else {
      const clone = path.match(/^(.+)\/\.claude\/worktrees\/[^/]+$/)?.[1];
      if (!clone) return "Wake has no record of its clone";
      dirs = await gitDirsOf(clone, path);
    }
    if (deps.clones) {
      await checkClone(deps.exec, cloneOf(dirs.commonDir), deps.clones, dirs.gitDir);
    }
    return dirs;
  } catch (error) {
    return messageOf(error);
  }
}

/** What becomes of one worktree, and why. */
async function judge(
  path: string,
  history: readonly RunRecord[],
  inUse: ReadonlySet<string>,
  deps: TidyDeps,
  fetched: Map<string, string | null>,
  o: { idleDays: number; desks: string },
): Promise<{
  remove: boolean;
  why: string;
  branch?: string;
  repo?: string;
  commonDir?: string;
  force?: boolean;
  /** Its uncommitted changes go with it: only ever a check's. */
  dirty?: boolean;
}> {
  if (inUse.has(path)) return { remove: false, why: "a run is in it" };
  const run = deps.exec;
  const last = lastIn(history, path);
  if (last?.herdr && (await deps.herdrOpen(last)))
    return { remove: false, why: "its herdr tab is open" };
  // Outside every sandbox, so only in git folders the clone vouches for, in
  // a clone whose settings are as Wake first saw them (the PR 68 review).
  const dirs = await trustedDirs(path, deps);
  if (typeof dirs === "string") return { remove: false, why: dirs };
  // A check's folder outlived its check (Wake stopped mid-run): its edits were only ever a trial.
  if (await onDesk(o.desks, path)) {
    return {
      remove: true,
      why: "its check is over",
      repo: cloneOf(dirs.commonDir),
      commonDir: dirs.commonDir,
      dirty: true,
    };
  }
  // Every git call names the vouched folders, so a .git swapped after the
  // check is never followed (the PR 68 review, round 3).
  const inTree = (args: string[]): string[] => [
    ...SAFE,
    "--git-dir",
    dirs.gitDir,
    "--work-tree",
    path,
    ...args,
  ];
  if ((await git(run, inTree(["status", "--porcelain"]), path)) !== "") {
    return { remove: false, why: "it has uncommitted changes" };
  }
  const branch = await git(run, inTree(["rev-parse", "--abbrev-ref", "HEAD"]), path);
  const repo = cloneOf(dirs.commonDir);
  // Once a tidy per clone: what the remote has now, without asking for a password.
  if (!fetched.has(repo)) {
    await run(
      [
        "/usr/bin/env",
        "GIT_TERMINAL_PROMPT=0",
        "git",
        ...SAFE,
        "--git-dir",
        dirs.commonDir,
        "-c",
        "http.lowSpeedLimit=1000",
        "-c",
        "http.lowSpeedTime=20",
        "fetch",
        "--prune",
        "--quiet",
        "origin",
      ],
      { cwd: repo },
    );
    const head = await run(
      ["git", "--git-dir", dirs.commonDir, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
      { cwd: repo },
    );
    fetched.set(repo, head.code === 0 ? head.stdout.trim() : null);
  }
  const lastAt = last ? (last.finishedAt ?? last.startedAt) : (await stat(path)).mtimeMs;
  const idle = deps.now - lastAt;
  const landed = await merged(run, inTree, path, repo, branch, fetched.get(repo) ?? null);
  if (landed) {
    if (idle < MERGED_HOURS * HOUR)
      return { remove: false, why: "merged, and a follow-up may still come" };
    return {
      remove: true,
      why: "its branch is merged",
      branch,
      repo,
      commonDir: dirs.commonDir,
      force: landed === "pull",
    };
  }
  const unpushed = Number(
    await git(run, inTree(["rev-list", "--count", "HEAD", "--not", "--remotes"]), path),
  );
  if (unpushed > 0)
    return { remove: false, why: `${unpushed} commit${unpushed === 1 ? "" : "s"} on no remote` };
  if (idle < o.idleDays * 24 * HOUR) return { remove: false, why: "used in the last week" };
  return {
    remove: true,
    why: `pushed, and untouched for ${o.idleDays} days`,
    branch,
    repo,
    commonDir: dirs.commonDir,
  };
}

/**
 * Removes the run worktrees Wake made that are finished with, without force,
 * so git itself refuses one with changes; its branch goes too where that
 * loses nothing. Says what it removed, and what it kept for holding work.
 */
export async function tidyWorktrees(
  o: { paths: Paths; history: readonly RunRecord[]; inUse: ReadonlySet<string>; idleDays?: number },
  deps: TidyDeps,
): Promise<Tidied> {
  const tidied: Tidied = { removed: [], kept: [] };
  const fetched = new Map<string, string | null>();
  for (const path of await madeWorktrees(o.paths.made)) {
    try {
      await stat(path);
    } catch {
      // Already gone, by hand or by git: nothing to remove, nothing to remember.
      await forgetWorktree(o.paths.made, path);
      continue;
    }
    try {
      const verdict = await judge(path, o.history, o.inUse, deps, fetched, {
        idleDays: o.idleDays ?? IDLE_DAYS,
        desks: o.paths.desks,
      });
      if (!verdict.remove || !verdict.repo || !verdict.commonDir) {
        if (!/^(a run is in it|used in the last week|merged, and)/.test(verdict.why)) {
          tidied.kept.push({ path, why: verdict.why });
        }
        continue;
      }
      const inClone = [...SAFE, "--git-dir", verdict.commonDir];
      await git(
        deps.exec,
        [...inClone, "worktree", "remove", ...(verdict.dirty ? ["--force"] : []), path],
        verdict.repo,
      );
      await forgetWorktree(o.paths.made, path);
      await removeDesk(o.paths.desks, path);
      await untrustCodexFolder(path);
      // A squash-merged branch is in its pull request, not in an ancestor: -D, as GitHub has it.
      if (verdict.branch && verdict.branch !== "HEAD") {
        await deps.exec(
          ["git", ...inClone, "branch", verdict.force ? "-D" : "-d", verdict.branch],
          {
            cwd: verdict.repo,
          },
        );
      }
      tidied.removed.push({ path, why: verdict.why });
    } catch (error) {
      tidied.kept.push({ path, why: error instanceof Error ? error.message : String(error) });
    }
  }
  return tidied;
}
