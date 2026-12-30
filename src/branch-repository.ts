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
import { cleanExec, cleanGit, type GitAt } from "./clean-git";
import { fetchOrigin, isAncestor, ORIGIN_HEADS, onOrigin } from "./commit";
import type { AgentTool } from "./contract";
import { Shareable } from "./errors";
import type { Exec } from "./exec";
import { githubRepo } from "./repos";
import type { FenceRecord } from "./run-fence";
import { checkedOutAt } from "./worktree";
import { cloneOf, gitDirsOf } from "./worktree-pointers";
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

const urls = (r: Branch, ...which: "--push"[]): Promise<string | null> =>
  cleanGit(r, ["remote", "get-url", ...which, "--all", "origin"]);

/** `owner/name` on GitHub, or the address, with no name or token in it. */
function named(url: string): string {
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
 * Before a run's worktree is prepared: whether its branch may get its note.
 * Not when it has none and uncommitted files are there. They can be another
 * repository's (a rename can lose the note, a new branch has none), and a
 * note would vouch for them. Codex doesn't run there at all, since Wake
 * publishes what is in its worktree; nor where origin has several addresses,
 * of which git fetches from the first and pushes to all.
 */
export async function mayNote(
  run: Exec,
  clone: string,
  branch: string,
  tool: AgentTool,
): Promise<boolean> {
  const commonDir = await realpath(join(clone, ".git"));
  const r = { ...gitAt({ gitDir: commonDir, commonDir }), branch };
  if (tool === "codex" && [await urls(r), await urls(r, "--push")].some((u) => u?.includes("\n"))) {
    throw new Shareable("The clone's origin has more than one address, so Codex can't run in it.");
  }
  const clean = async (): Promise<boolean> => {
    const there = await checkedOutAt(run, clone, branch);
    if (!there || (await noteOf(r)) !== null) return true;
    return !(await hasChanges(await gitDirsOf(clone, there), there));
  };
  // Another tool runs as it always did, where Wake can't tell; only without a note.
  if (tool !== "codex") return await clean().catch(() => false);
  if (await clean()) return true;
  throw new Shareable(
    `${branch} has uncommitted files, and Wake can't tell which repository they are for. Commit or remove them, then ask again.`,
  );
}

/** Where a Codex run's branch is fetched from and pushed to, by address: the name `origin` can mean another elsewhere in the clone. */
export type Addresses = { from: string; to: string };

/**
 * Before any run, whatever its tool: the branch is this run's repository's,
 * noted now when it was nobody's and `note` allows; Shareable otherwise.
 * Codex's work is delivered by Wake, so its clone also has to fetch from and
 * push to that repository itself, and Wake keeps to the addresses it gives.
 */
export async function claimBranch(
  r: Branch & { repo: string },
  tool: AgentTool,
  note = true,
): Promise<Addresses | undefined> {
  const repo = r.repo.toLowerCase();
  const known = await noteOf(r);
  const [from, to] = [(await urls(r)) ?? "", (await urls(r, "--push")) ?? ""];
  const now = named(to) === repo ? repo : `${repo}, pushed to ${named(to)}`;
  if (known !== null && known !== now) {
    throw new Shareable(
      `${r.branch} belongs to ${shown(known)}, and this clone is now for ${shown(now)}. Point origin back, or delete the branch.`,
    );
  }
  if (tool === "codex") {
    if (githubRepo(from) !== repo || githubRepo(to) !== repo) {
      throw new Shareable(
        `Codex needs a clone whose origin both fetches from and pushes to ${repo} on GitHub, by an address with no name or token in it, and this one's doesn't.`,
      );
    }
    await literal(r, from);
  }
  if (known === null && note) {
    await write(r, REPOSITORY, now).catch(() => {
      throw cant(r, "note");
    });
  }
  return tool === "codex" ? { from, to } : undefined;
}

/**
 * Refuses an address git would take for another one, in the worktree or in
 * the clone, where the fetch runs: settings can differ between the two
 * (`includeIf`), and one can rewrite what another already has.
 */
async function literal(r: Branch, url: string): Promise<void> {
  const ask = ["ls-remote", "--get-url", url];
  for (const at of [r, { ...r, gitDir: r.commonDir }]) {
    if ((await cleanGit(at, ask)) !== url) {
      throw new Shareable(
        "The clone's git settings lead origin's own address somewhere else, so Codex can't run in it.",
      );
    }
  }
}

/** What GitHub has of a branch: `tip` is the local one's commit when GitHub has or had it, `remote` is GitHub's. */
export type Published = { tip?: string; remote: string };

/**
 * Whether the commit the branch is at is on GitHub now, or Wake once pushed
 * it there; otherwise it is somebody's that isn't. Asked of GitHub itself: a
 * ref the clone has of it can be old, or set by hand. Read before another
 * fetch may write the same refs, which can be from another repository.
 */
export async function publishedTip(r: Branch, from: string): Promise<Published> {
  const [run, clone] = [cleanExec(r), cloneOf(r.commonDir)];
  const pushed = await read(r, PUSHED, /^[0-9a-f]{40,64}$/);
  const at = (ref: string): Promise<string | null> =>
    cleanGit(r, ["rev-parse", "-q", "--verify", ref]);
  return await fetchOrigin(run, clone, from, async () => {
    const remote = (await at(`${ORIGIN_HEADS}${r.branch}`)) ?? "";
    const tip = await at(`refs/heads/${r.branch}^{commit}`);
    if (!tip) return { remote };
    if (pushed && (await isAncestor(run, clone, tip, pushed))) return { tip, remote };
    return await onOrigin(run, clone, tip).then(
      () => ({ tip, remote }),
      (error: unknown) => {
        if (error instanceof Shareable) return { remote };
        throw error;
      },
    );
  });
}
