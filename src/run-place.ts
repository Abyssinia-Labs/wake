// Where a summons's run works (run.ts): the clone the person approved and a
// worktree of it, a check's own folder, or a room when there is no
// repository. Each refusal is in words the app shows.
import { mkdir, realpath } from "node:fs/promises";
import { join, relative } from "node:path";
import { mayNote } from "./branch-repository";
import { prepareCheck } from "./check-worktree";
import { checkClone } from "./clone-guard";
import { approveLine } from "./commands/repos";
import { plainGit } from "./commit";
import { type PairedApp, type Paths, repoApproved } from "./config";
import type { AgentTool, Summons } from "./contract";
import type { Exec } from "./exec";
import { prepareFix, tipOf } from "./fix-worktree";
import { incidentOf, incidentRole } from "./incidents";
import { installDependencies } from "./install";
import { messageOf } from "./log";
import { madeBranches, madeWorktrees, rememberBranch, rememberWorktree } from "./made";
import { findClone } from "./repos";
import type { RunDeps, RunOptions } from "./run";
import { isMade, type Prepared, prepareWorktree, worktreeRoot } from "./worktree";

export type RunPlace = {
  cwd: string;
  /** The clone and its default branch, when the run has a repository. */
  clone: string;
  defaultBranch?: string;
  /** Where a check's agent starts: the folder its worktree is in (check-worktree.ts). */
  desk?: string;
  /** Whether its branch may be noted as its repository's (branch-repository.ts). */
  note?: boolean;
};

/**
 * The name of a pairing's room: its domain, not the name the app gives
 * itself, which another domain could give too (the 2026-12-03 review, C1).
 */
export function roomName(app: Pick<PairedApp, "domain">): string {
  return app.domain.replace(/[^A-Za-z0-9.-]/g, "_");
}

/** A room for runs without a repository: the app's own folder, never outside `rooms`. */
export function roomOf(rooms: string, app: string): string {
  const room = join(rooms, app);
  const inside = relative(rooms, room);
  if (!inside || inside.startsWith("..") || inside.includes("/")) {
    throw new Error(`No room for an app named ${JSON.stringify(app)}.`);
  }
  return room;
}

/**
 * Whose turn on a branch a run waits for, and the clone it was found in. By
 * clone, not repository: its origin may change, and its worktree is the same one.
 */
export async function branchTurn(
  o: Pick<RunOptions, "config" | "deps">,
  repo: string,
  branch: string,
): Promise<{ key: string; held: string | null }> {
  const held = await findClone(o.deps.exec, repo, o.config.roots);
  const where = held ? await realpath(join(held, ".git")) : repo.toLowerCase();
  return { key: `${where}#${branch}`, held };
}

export async function settlePlace(
  summons: Summons,
  app: PairedApp,
  tool: AgentTool,
  o: Pick<RunOptions, "config" | "paths" | "deps" | "onEvent" | "held">,
): Promise<RunPlace | { refused: string }> {
  const { exec } = o.deps;
  const check = incidentRole(summons) === "check" ? summons.commit : undefined;
  if (!summons.repo || !(summons.branch || check)) {
    // No repository: an empty folder per app, with the app's tools only.
    const room = roomOf(o.paths.rooms, roomName(app));
    await mkdir(room, { recursive: true });
    return { cwd: room, clone: "" };
  }
  if (!repoApproved(o.config, app.domain, summons.repo)) {
    return {
      refused: `This machine hasn't approved ${summons.repo.toLowerCase()} for ${app.domain}. To let runs work there: ${approveLine(app.domain, summons.repo)}`,
    };
  }
  const clone = await findClone(exec, summons.repo, o.config.roots);
  // Looked for again: its origin may have changed while the run waited its turn.
  if (!clone || (o.held !== undefined && clone !== o.held)) {
    // The folders searched stay on this machine; the reason goes to the app.
    return {
      refused: `No clone of ${summons.repo} in the folders Wake looks in (wakectl status).`,
    };
  }
  await checkClone(exec, clone, o.paths.clones);
  const root = worktreeRoot(tool, clone);
  // An incident's git (commit.ts); the install, and any other run's, as they were.
  const plain = incidentRole(summons) ? await plainGit(exec, clone) : {};
  const git: Exec = (cmd, how) => exec(cmd, { ...how, env: { ...plain, ...how?.env } });
  if (check) {
    const { cwd, desk, defaultBranch } = await prepareCheck(git, {
      clone,
      commit: check,
      base: summons.base ?? "",
      root,
      id: o.deps.newId(),
      desks: o.paths.desks,
    });
    await rememberWorktree(o.paths.made, cwd);
    await install(cwd, o);
    return { cwd, desk, clone, defaultBranch };
  }
  const branch = summons.branch ?? "";
  const note = await mayNote(exec, clone, branch, tool);
  const prepared =
    incidentRole(summons) === "fix"
      ? await fixPlace(git, summons, app, { clone, branch, root }, o)
      : await prepareWorktree(exec, {
          clone,
          branch,
          root,
          ours: async (path) => isMade(await madeWorktrees(o.paths.made), path),
          madeBranch: async (name) =>
            (await (o.deps.madeBranches ?? (() => madeBranches(o.paths.branches)))()).includes(
              `${clone}#${name}`,
            ),
        });
  await rememberWorktree(o.paths.made, prepared.cwd);
  if (prepared.created) await rememberBranch(o.paths.branches, clone, branch);
  await install(prepared.cwd, o);
  return { cwd: prepared.cwd, clone, defaultBranch: prepared.defaultBranch, note };
}

/** An install that can't even start, an incident's out of time, leaves a place that is cleaned up like any other. */
async function install(
  cwd: string,
  o: { deps: RunDeps; onEvent?: (line: string) => void },
): Promise<void> {
  const say = (line: string): void => o.onEvent?.(line);
  await installDependencies(o.deps.exec, cwd, say).catch((error) =>
    say(`dependencies weren't installed: ${messageOf(error)}`),
  );
}

/** An incident's fix starts from the version that broke, on a branch nobody else had a hand in. */
async function fixPlace(
  git: Exec,
  summons: Summons,
  app: PairedApp,
  where: { clone: string; branch: string; root: string },
  o: { paths: Paths },
): Promise<Prepared> {
  const { repo = "", commit = "" } = summons;
  const fix = { incident: incidentOf(app, summons), repo, commit, branch: where.branch };
  const tip = await tipOf(o.paths.fixes, fix);
  return await prepareFix(git, { ...where, commit, tip });
}
