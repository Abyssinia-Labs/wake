// What Wake settles about a run's reach before its agent starts (the
// 2026-12-03 review, C1, C3 and C4): whether the MCP server it is told to
// use is its app's, what its shell may not read, and the record Wake's run
// tools read to push, fetch and use gh for its repository alone.
import { readdir, readlink, realpath } from "node:fs/promises";
import { userInfo } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { claimBranch, publishedTip } from "./branch-repository";
import { readSignIn } from "./claude-user";
import { cleanGit } from "./clean-git";
import type { HookCommand } from "./commands/hook";
import type { PairedApp } from "./config";
import type { AgentTool } from "./contract";
import { messageStamp } from "./finish/message";
import { writeLaunchers } from "./launchers";
import { mcpOwner } from "./mcp-owner";
import { readDenials, TOOLCHAINS } from "./read-fence";
import { configHash, type FenceRecord, writeFence } from "./run-fence";
import { type CheckServers, checkServers } from "./runners/codex-check";
import { gitDirsOf } from "./worktree-pointers";

export type Guarded = {
  readDenials: string[];
  /**
   * In the clone's git folder, what a run's shell may never write: its
   * config and hooks, which Wake's own git and the person's obey, and the
   * default branch's ref (the PR 68 review, item 2).
   */
  writeDenials: string[];
  mcpRefused: boolean;
  /** For a check, which of the tool's MCP servers are the app's (runners/codex-check.ts). */
  servers?: CheckServers;
  /** Where the refused server points, for the log. */
  elsewhere?: string;
  /** How the person's Claude Code signs in (claude-user.ts). */
  signIn?: Record<string, unknown>;
  /** The folder of this Wake's launchers, first on the run's PATH (launchers.ts). */
  bin?: string;
};

export type GuardInput = {
  tool: AgentTool;
  app: PairedApp;
  cwd: string;
  /** The run's repository, when it has one: a room has none. */
  repo?: {
    name: string;
    branch: string;
    defaultBranch: string;
    clone: string;
    /** The commit it checks, when it is a check. */
    check?: string;
    /** False when the branch may not be noted as the repository's: it has files nobody can place. */
    note?: boolean | undefined;
  };
};

export type Guard = (o: GuardInput) => Promise<Guarded>;

async function real(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return path;
  }
}

/**
 * The links in the home a path passes through. Codex's installer links its
 * command to `…/standalone/current/bin/codex`, where `current` is a link
 * too: denied, it stopped every Codex run before it began (WAK-35). Reading
 * a link says nothing of what it leads to, which is kept or denied by its
 * own path.
 */
async function linksOn(path: string, home: string, depth = 0): Promise<string[]> {
  if (!path.startsWith(`${home}/`) || depth > 8) return [];
  const parts = relative(home, path).split("/");
  for (let i = 1; i <= parts.length; i++) {
    const at = join(home, ...parts.slice(0, i));
    const to = await readlink(at).catch(() => null);
    if (to === null) continue;
    const next = resolve(dirname(at), to, ...parts.slice(i));
    return [at, ...(await linksOn(next, home, depth + 1))];
  }
  return [];
}

/**
 * Where the commands in ~/.local/bin really are: installers link them there
 * from their own folders (Codex's from ~/.codex/packages), and a command
 * whose file can't be read can't start.
 */
async function linkedTools(home: string): Promise<string[]> {
  const bin = join(home, ".local", "bin");
  let names: string[] = [];
  try {
    names = await readdir(bin);
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const name of names) {
    const target = await real(join(bin, name));
    if (target === join(bin, name)) continue;
    // The tool's whole install, not just the folder its file is in: a pipx
    // or uv tool's venv, a Codex release (the PR 68 review). Never a folder
    // right under the home, which would keep all of ~/.something.
    const install = dirname(dirname(target));
    const depth = relative(home, install).split("/").length;
    found.push(...(await linksOn(join(bin, name), home)));
    found.push(install.startsWith(`${home}/`) && depth >= 2 ? install : dirname(target));
  }
  return found;
}

export function realGuard(
  fences: string,
  home: string = userInfo().homedir,
  self?: HookCommand,
): Guard {
  return async (o) => {
    const owner = await mcpOwner(o.tool, o.app.mcpServer ?? o.app.app, o.app.domain);
    const cwd = await real(o.cwd);
    const keep = [cwd, ...TOOLCHAINS.map((one) => join(home, one)), ...(await linkedTools(home))];
    const writeDenials: string[] = [];
    if (o.repo) {
      // From the clone's side, never the worktree's own files (worktree-pointers.ts).
      const { gitDir, commonDir } = await gitDirsOf(o.repo.clone, cwd);
      keep.push(commonDir);
      const others = (await readdir(join(commonDir, "worktrees")).catch(() => [] as string[]))
        .map((name) => join(commonDir, "worktrees", name))
        .filter((one) => one !== gitDir);
      writeDenials.push(
        // What Wake's own git and the person's obey, and the default branch.
        ...[
          "config",
          "config.worktree",
          "HEAD",
          "hooks",
          "modules",
          "info",
          "packed-refs",
          "shallow",
          `refs/heads/${o.repo.defaultBranch}`,
          // One would show another commit in place of the one a check reads.
          "refs/replace",
          // What Wake last saw on origin (commit.ts).
          "refs/wake",
        ].map((part) => join(commonDir, part)),
        // The pointers that say which git folder is this worktree's (the PR 68 review, round 2).
        join(cwd, ".git"),
        join(gitDir, "commondir"),
        join(gitDir, "gitdir"),
        join(gitDir, "config.worktree"),
        // Every other worktree's git folder.
        ...others,
      );
      const where = { cwd, gitDir, commonDir };
      const git = Bun.which("git") ?? "/usr/bin/git";
      const path = process.env.PATH ?? "/usr/bin:/bin";
      const xdg = process.env.XDG_CONFIG_HOME;
      // An earlier run's message, or a person's draft, never commits this run's changes.
      const codex = o.tool === "codex" && !o.repo.check;
      const message = codex ? await messageStamp(cwd) : "";
      const at = { ...where, git, path, ...(xdg ? { xdg } : {}) };
      const branch = { ...at, repo: o.repo.name, branch: o.repo.branch };
      // A check has no branch, so it leaves no note and Wake finishes nothing for it.
      const by = o.repo.check ? undefined : await claimBranch(branch, o.tool, o.repo.note);
      const github = by ? await publishedTip(branch, by.from) : undefined;
      const tracking = `refs/remotes/origin/${o.repo.branch}`;
      const record: FenceRecord = {
        ...where,
        repo: o.repo.name,
        branch: o.repo.branch,
        defaultBranch: o.repo.defaultBranch,
        ...(o.repo.check ? { check: o.repo.check } : {}),
        domain: o.app.domain,
        git,
        gh: Bun.which("gh"),
        path,
        ...(xdg ? { xdg } : {}),
        ...(message ? { message } : {}),
        ...(by ? { address: by.to } : {}),
        ...(github?.tip ? { published: github.tip } : {}),
        // Fetched just now (worktree.ts, commit.ts); any later fetch, another run's too, may move it.
        remote:
          github?.remote ?? (await cleanGit(at, ["rev-parse", "-q", "--verify", tracking])) ?? "",
        configHash: await configHash(at),
      };
      await writeFence(fences, record);
    }
    return {
      readDenials: await readDenials({ home: await real(home), keep }),
      writeDenials,
      ...(o.tool === "claude" ? { signIn: await readSignIn(home) } : {}),
      mcpRefused: !owner.ok,
      ...(o.repo?.check
        ? {
            servers: await checkServers(
              { name: o.app.mcpServer ?? o.app.app, domain: o.app.domain },
              home,
            ),
          }
        : {}),
      ...(owner.ok ? {} : { elsewhere: owner.elsewhere }),
      // Beside the fence records, where no run may write.
      bin: await writeLaunchers(join(dirname(fences), "bin"), self),
    };
  };
}
