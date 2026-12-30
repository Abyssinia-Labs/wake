// Which repository a run's branch belongs to: the one its first run was for,
// for as long as the branch exists. A clone can be pointed at another
// repository between two runs, and the branch and its worktree still hold
// what was meant for the first. Wake doesn't judge whether anything is left
// there (the fifth PR 80 review); it runs nothing on that branch.
//
// Kept in the clone's git config, on the branch: git moves it when the
// branch is renamed or the clone moves, and drops it with the branch.
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { cleanGit, type GitAt } from "./clean-git";
import type { AgentTool } from "./contract";
import { Shareable } from "./errors";
import type { Exec } from "./exec";
import { githubRepo } from "./repos";
import type { FenceRecord } from "./run-fence";
import { checkedOutAt } from "./worktree";
import { gitDirsOf } from "./worktree-pointers";
import { gitAt, hasChanges } from "./worktree-remove";

type Branch = GitAt & Pick<FenceRecord, "branch">;

const REPOSITORY = "wakeRepository";
/** The last commit of the branch Wake pushed itself: GitHub had it, also once it is merged and deleted. */
const PUSHED = "wakePushed";

/** One of Wake's settings on the branch, or null when it is cleanly not set; an error otherwise. */
async function read(r: Branch, key: string, valid: RegExp): Promise<string | null> {
  const said = await cleanGit(r, ["config", "--null", "--get-all", `branch.${r.branch}.${key}`]);
  if (said === null) return null;
  const [value = "", ...rest] = said.split("\0");
  if (rest.length !== 1 || !valid.test(value)) throw new Error(`${key} isn't one value of Wake's`);
  return value;
}

/** Git locks the file while it writes, and fails at once when another git has it: so a few tries. */
async function write(r: Branch, key: string, value: string): Promise<void> {
  const args = ["config", "--local", "--replace-all", `branch.${r.branch}.${key}`, value];
  for (let tries = 20; ; tries -= 1) {
    try {
      if ((await cleanGit({ ...r, signal: undefined }, args)) !== null) return;
      throw new Error("git config refused");
    } catch (error) {
      if (tries === 0) throw error;
      await Bun.sleep(100);
    }
  }
}

export const notePushed = (r: Branch, commit: string): Promise<void> => write(r, PUSHED, commit);

/** Where git fetches from or pushes to now: `owner/name` on GitHub, or the address, with no name or token in it. */
async function address(r: Branch, ...which: "--push"[]): Promise<string> {
  const url = (await cleanGit(r, ["remote", "get-url", ...which, "--all", "origin"])) ?? "";
  const bare = url.replace(/\/\/[^/@?#]*@/g, "//").replace(/\s+/g, " ");
  return githubRepo(url) ?? githubRepo(bare) ?? bare;
}

const NAME = "[\\w.-]+/[\\w.-]+";
/** What is kept: the repository, and where its clone pushes when that is elsewhere (a fork). */
const KEPT = new RegExp(`^${NAME}(, pushed to .+)?$`);
/** As the app may show it: nothing of this machine. */
const shown = (kept: string): string =>
  new RegExp(`^${NAME}(, pushed to ${NAME})?$`).test(kept)
    ? kept
    : kept.replace(/, pushed to .*/, ", pushed outside GitHub");

const cant = (r: Branch, what: string): Shareable =>
  new Shareable(
    `Wake can't ${what} which repository ${r.branch} belongs to in the clone's git settings, so it runs nothing there.`,
  );
const noteOf = (r: Branch): Promise<string | null> =>
  read(r, REPOSITORY, KEPT).catch(() => {
    throw cant(r, "read");
  });

/**
 * Before the worktree of a Codex run is prepared, since Wake publishes what
 * is in it. Of several addresses git fetches from the first and pushes to
 * all. And uncommitted files on a branch without a note can be another
 * repository's: a rename can lose the note, a new branch has none.
 */
export async function readyForCodex(run: Exec, clone: string, branch: string): Promise<void> {
  const commonDir = await realpath(join(clone, ".git"));
  const r = { ...gitAt({ gitDir: commonDir, commonDir }), branch };
  for (const which of [[], ["--push"]]) {
    const all = await cleanGit(r, ["remote", "get-url", ...which, "--all", "origin"]);
    if (all?.includes("\n")) {
      throw new Shareable(
        "The clone's origin has more than one address, so Codex can't run in it.",
      );
    }
  }
  const there = await checkedOutAt(run, clone, branch);
  if (!there || (await noteOf(r)) !== null) return;
  if (await hasChanges(await gitDirsOf(clone, there), there)) {
    throw new Shareable(
      `${branch} has uncommitted files, and Wake can't tell which repository they are for. Commit or remove them, then ask again.`,
    );
  }
}

/**
 * Before any run, whatever its tool: the branch is this run's repository's,
 * noted now when it was nobody's; Shareable otherwise. Codex's work is
 * delivered by Wake, so its clone also has to fetch from and push to that
 * repository itself.
 */
export async function claimBranch(r: Branch & { repo: string }, tool: AgentTool): Promise<void> {
  const repo = r.repo.toLowerCase();
  const known = await noteOf(r);
  const [from, to] = [await address(r), await address(r, "--push")];
  const now = to === repo ? repo : `${repo}, pushed to ${to}`;
  if (known !== null && known !== now) {
    throw new Shareable(
      `${r.branch} belongs to ${shown(known)}, and this clone is now for ${shown(now)}. Point origin back, or delete the branch.`,
    );
  }
  if (tool === "codex" && (from !== repo || to !== repo)) {
    throw new Shareable(
      `Codex needs a clone whose origin both fetches from and pushes to ${repo} on GitHub, and this one's doesn't.`,
    );
  }
  if (known === null) {
    await write(r, REPOSITORY, now).catch(() => {
      throw cant(r, "note");
    });
  }
}

/**
 * The commit the branch is at, when all of it is on GitHub now or Wake once
 * pushed it there; undefined when it has work of somebody's that isn't. Asked
 * of GitHub itself: a ref the clone has of it can be old, or set by hand.
 */
export async function publishedTip(r: Branch): Promise<string | undefined> {
  const args = ["--quiet", "--prune", "--no-tags", "--no-recurse-submodules", "origin"];
  const every = "+refs/heads/*:refs/remotes/origin/*";
  if ((await cleanGit(r, ["fetch", ...args, every])) === null) throw new Error("git fetch failed");
  const fetched = await Bun.file(join(r.gitDir, "FETCH_HEAD")).text();
  const there = fetched.match(/^[0-9a-f]{40,64}(?=\t)/gm) ?? [];
  const pushed = await read(r, PUSHED, /^[0-9a-f]{40,64}$/);
  const tip = await cleanGit(r, ["rev-parse", "-q", "--verify", `refs/heads/${r.branch}^{commit}`]);
  if (!tip) return undefined;
  const without = [...there, ...(pushed ? [pushed] : [])].map((one) => `^${one}\n`);
  const lacking = await cleanGit(
    r,
    ["rev-list", "--count", "--ignore-missing", "--stdin"],
    `${tip}\n${without.join("")}`,
  );
  return lacking === "0" ? tip : undefined;
}
