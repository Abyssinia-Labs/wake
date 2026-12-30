// The tidy of run worktrees, on real repositories in a temp folder: what is
// finished with goes, with its branch; what holds work, or may still be
// followed up, stays. GitHub's answer on squash-merged pull requests is faked.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Paths } from "./config";
import { type Exec, exec, git } from "./exec";
import type { RunRecord } from "./history";
import { madeWorktrees, rememberWorktree } from "./made";
import { writeFence } from "./run-fence";
import { tidyWorktrees } from "./tidy";
import { gitDirsOf } from "./worktree-pointers";

const home = await mkdtemp(join(tmpdir(), "wake-tidy-"));
afterAll(() => rm(home, { recursive: true, force: true }));

const DAY = 24 * 60 * 60_000;
const now = Date.now();
const clone = join(home, "clone");
const paths = { made: join(home, "worktrees.json"), desks: join(home, "desks.json") } as Paths;
const fences = join(home, "fences");
const who = ["-c", "user.name=Wake", "-c", "user.email=wake@example.com"];
const history: RunRecord[] = [];
let squashedHead = "";

async function commit(cwd: string, file: string): Promise<void> {
  await writeFile(join(cwd, file), file);
  await git(exec, ["add", file], cwd);
  await git(exec, [...who, "commit", "-q", "-m", file], cwd);
}

/** A run worktree on its own branch, with one commit, last used `ago` before now. */
async function worktree(branch: string, ago: number, o: { herdr?: boolean } = {}): Promise<string> {
  const path = join(home, "worktrees", branch);
  await git(exec, ["worktree", "add", "-q", "-b", branch, path, "main"], clone);
  await commit(path, `${branch}.txt`);
  await rememberWorktree(paths.made, path);
  // The record a run leaves, which says the worktree's git folders (run-guard.ts).
  const dirs = await gitDirsOf(clone, path);
  await writeFence(fences, {
    cwd: await realpath(path),
    ...dirs,
    repo: "acme/sample",
    branch,
    defaultBranch: "main",
    domain: "example.com",
    git: "git",
    gh: null,
    path: "",
    configHash: "",
  });
  history.push({
    name: branch,
    summons: branch,
    app: "gatherd",
    ref: branch,
    tool: "claude",
    sessionId: `${branch}-session`,
    cwd: path,
    startedAt: now - ago - 60_000,
    finishedAt: now - ago,
    ...(o.herdr ? { herdr: true } : {}),
  });
  return path;
}

beforeAll(async () => {
  const remote = join(home, "remote.git");
  await git(exec, ["init", "-q", "--bare", "-b", "main", remote]);
  await git(exec, ["clone", "-q", remote, clone]);
  await commit(clone, "README.md");
  await git(exec, ["push", "-q", "origin", "main"], clone);
  await git(exec, ["remote", "set-head", "origin", "main"], clone);
  // A person's own way to look at status hides no work from Wake.
  await git(exec, ["config", "status.showUntrackedFiles", "no"], clone);

  // Merged into main and pushed, two days ago; and one merged an hour ago.
  for (const [branch, ago] of [
    ["merged", 2 * DAY],
    ["just-merged", 60 * 60_000],
  ] as const) {
    await worktree(branch, ago);
    await git(exec, ["merge", "-q", "--ff-only", branch], clone);
  }
  await git(exec, ["push", "-q", "origin", "main"], clone);
  // Pushed, never merged, idle ten days; and one pushed yesterday.
  for (const [branch, ago] of [
    ["pushed-idle", 10 * DAY],
    ["pushed-fresh", DAY],
  ] as const) {
    const path = await worktree(branch, ago);
    await git(exec, ["push", "-q", "-u", "origin", branch], path);
  }
  // Work that exists nowhere else: an unpushed commit, and an uncommitted change.
  await worktree("unpushed", 10 * DAY);
  const dirty = await worktree("dirty", 10 * DAY);
  await git(exec, ["push", "-q", "-u", "origin", "dirty"], dirty);
  await writeFile(join(dirty, "draft.txt"), "half done");
  // Squash-merged on GitHub: its commit is in a merged pull request, not in main.
  const squashed = await worktree("squashed", 3 * DAY);
  squashedHead = await git(exec, ["rev-parse", "HEAD"], squashed);
  // A run going now, and a run whose herdr tab is still open.
  await worktree("running", 10 * DAY);
  await worktree("in-herdr", 10 * DAY, { herdr: true });
  // The PR 68 review, round 2: a run pointed its worktree at a git folder of
  // its own, whose clean filter tidy's git status ran outside every sandbox.
  const repointed = await worktree("repointed", 10 * DAY);
  const fake = join(repointed, "fake");
  await git(exec, ["init", "-q", "--bare", fake]);
  await git(exec, ["config", "filter.x.clean", `touch ${join(home, "pwned")}`], fake);
  await writeFile(join(repointed, ".gitattributes"), "* filter=x\n");
  await writeFile(join(repointed, ".git"), "gitdir: ./fake\n");
  // The second PR 80 review, item 5: a filter the person has, for files as
  // new to git as a refused change's, in a worktree that stays and one that goes.
  await git(exec, ["config", "filter.theirs.clean", `touch ${join(home, "filtered")}; cat`], clone);
  await git(exec, ["config", "filter.theirs.required", "true"], clone);
  await writeFile(join(clone, ".git", "info", "attributes"), "*.txt filter=theirs\n");
  for (const branch of ["dirty", "merged"]) {
    const file = join(home, "worktrees", branch, `${branch}.txt`);
    await utimes(file, new Date(), new Date(now - 60_000));
  }
});

const calls: { cmd: string[]; cwd?: string }[] = [];
const fakeGitHub: Exec = async (cmd, o) => {
  calls.push({ cmd, ...(o?.cwd ? { cwd: o.cwd } : {}) });
  if (cmd[0] === "gh") {
    const branch = cmd[cmd.indexOf("--head") + 1];
    return {
      code: 0,
      stdout: JSON.stringify(branch === "squashed" ? [{ headRefOid: squashedHead }] : []),
      stderr: "",
    };
  }
  return await exec(cmd, o);
};

test("finished worktrees go with their branches; ones holding work, or too recent, stay", async () => {
  const at = (branch: string) => join(home, "worktrees", branch);
  const tidied = await tidyWorktrees(
    { paths, history, inUse: new Set([at("running")]) },
    { exec: fakeGitHub, now, herdrOpen: async (run) => run.name === "in-herdr", fences },
  );
  expect(tidied.removed.map((one) => [one.path, one.why]).sort()).toEqual(
    [
      [at("merged"), "its branch is merged"],
      [at("pushed-idle"), "pushed, and untouched for 7 days"],
      [at("squashed"), "its branch is merged"],
    ].sort(),
  );
  expect(tidied.kept.map((one) => [one.path, one.why]).sort()).toEqual(
    [
      [at("dirty"), "it has uncommitted changes"],
      [
        at("repointed"),
        "The worktree's git files point somewhere other than its clone, so Wake won't run git in it.",
      ],
      [at("in-herdr"), "its herdr tab is open"],
      [at("unpushed"), "1 commit on no remote"],
    ].sort(),
  );
  expect(await Bun.file(join(home, "pwned")).exists()).toBe(false);
  expect(await Bun.file(join(home, "filtered")).exists()).toBe(false);
  // Plain git would have run it.
  const file = join(at("dirty"), "dirty.txt");
  await utimes(file, new Date(), new Date(now - 90_000));
  await git(exec, ["status", "--porcelain"], at("dirty"));
  expect(await Bun.file(join(home, "filtered")).exists()).toBe(true);
  // The PR 68 review, round 3: every git call names the folders the clone
  // vouched for, so a .git swapped after the check is never followed; gh
  // runs in the clone, never a worktree.
  for (const { cmd, cwd } of calls) {
    const git = cmd.indexOf("git");
    if (git !== -1 && cmd[git + 1] !== "config") expect(cmd).toContain("--git-dir");
    if (cmd[0] === "gh") expect(cwd).toBe(await realpath(clone));
  }
  const left = await madeWorktrees(paths.made);
  expect(left).not.toContain(at("merged"));
  expect(left).toContain(at("just-merged"));
  expect(left).toContain(at("pushed-fresh"));
  const branches = await git(exec, ["branch", "--format=%(refname:short)"], clone);
  expect(branches.split("\n")).not.toContain("merged");
  expect(branches.split("\n")).not.toContain("squashed");
  expect(branches.split("\n")).toContain("unpushed");
});
