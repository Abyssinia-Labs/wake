// A fresh worktree has no node_modules, so a run's typecheck failed on a
// package its tests never touched (GAT-20, 2026-10-08). Where the repository
// is a Bun one, Wake installs from its lockfile before the agent starts;
// anything else is left to the agent. A failed install is said, not fatal.
// Without the repository's install scripts: they are the branch's code,
// and this runs before any agent and outside every fence (the security
// pass). A build that needs them gets them when the agent runs it.
import { access } from "node:fs/promises";
import { join } from "node:path";
import type { Exec } from "./exec";

async function has(cwd: string, file: string): Promise<boolean> {
  try {
    await access(join(cwd, file));
    return true;
  } catch {
    return false;
  }
}

/** True when it installed; a line for the log either way. */
export async function installDependencies(
  run: Exec,
  cwd: string,
  say: (line: string) => void,
  which: (program: string) => string | null = Bun.which,
): Promise<boolean> {
  if (!(await has(cwd, "bun.lock")) && !(await has(cwd, "bun.lockb"))) return false;
  if (await has(cwd, "node_modules")) return false;
  // Wake's single binary carries its own Bun, so `bun` may not be installed:
  // spawning it then threw and failed the run (the 2026-12-03 review, C10).
  if (!which("bun")) {
    say("bun isn't installed, so dependencies weren't installed; the agent will have to");
    return false;
  }
  const result = await run(["bun", "install", "--frozen-lockfile", "--ignore-scripts"], { cwd });
  if (result.code === 0) {
    say("installed dependencies (bun install --frozen-lockfile --ignore-scripts)");
    return true;
  }
  const why = result.stderr.trim().split("\n").at(-1) ?? "";
  say(`bun install failed${why ? `: ${why}` : ""}; the agent will have to install`);
  return false;
}
