// Where a summons's run works (run.ts): the clone the person approved and a
// worktree of it, a check's own folder, or a room when there is no
// repository. Each refusal is in words the app shows.
import { mkdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { prepareCheck } from "./check-worktree";
import { checkClone } from "./clone-guard";
import { approveLine } from "./commands/repos";
import { type Config, type PairedApp, type Paths, repoApproved } from "./config";
import type { AgentTool, Summons } from "./contract";
import { incidentRole } from "./incidents";
import { installDependencies } from "./install";
import { madeBranches, madeWorktrees, rememberBranch, rememberWorktree } from "./made";
import { findClone } from "./repos";
import type { RunDeps } from "./run";
import { isMade, prepareWorktree, worktreeRoot } from "./worktree";

export type RunPlace = {
  cwd: string;
  /** The clone and its default branch, when the run has a repository. */
  clone: string;
  defaultBranch?: string;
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

export async function settlePlace(
  summons: Summons,
  app: PairedApp,
  tool: AgentTool,
  o: { config: Config; paths: Paths; deps: RunDeps; onEvent?: (line: string) => void },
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
  if (!clone) {
    // The folders searched stay on this machine; the reason goes to the app.
    return {
      refused: `No clone of ${summons.repo} in the folders Wake looks in (wakectl status).`,
    };
  }
  await checkClone(exec, clone, o.paths.clones);
  const root = worktreeRoot(tool, clone);
  if (check) {
    const { cwd, defaultBranch } = await prepareCheck(exec, {
      clone,
      commit: check,
      root,
      id: o.deps.newId(),
    });
    await rememberWorktree(o.paths.made, cwd);
    await installDependencies(exec, cwd, (line) => o.onEvent?.(line));
    return { cwd, clone, defaultBranch };
  }
  const branch = summons.branch ?? "";
  const prepared = await prepareWorktree(exec, {
    clone,
    branch,
    root,
    // An incident's fix starts from the version that broke, never the default branch.
    ...(incidentRole(summons) && summons.commit ? { from: summons.commit } : {}),
    ours: async (path) => isMade(await madeWorktrees(o.paths.made), path),
    madeBranch: async (name) =>
      (await (o.deps.madeBranches ?? (() => madeBranches(o.paths.branches)))()).includes(
        `${clone}#${name}`,
      ),
  });
  await rememberWorktree(o.paths.made, prepared.cwd);
  if (prepared.created) await rememberBranch(o.paths.branches, clone, branch);
  await installDependencies(exec, prepared.cwd, (line) => o.onEvent?.(line));
  return { cwd: prepared.cwd, clone, defaultBranch: prepared.defaultBranch };
}
