// What a run's shell may read in the person's home: nothing but the run's
// own worktree, its clone's git folder and the toolchains (the 2026-12-03
// review, C4). A list of known secrets always missed one (~/.claude.json's
// MCP tokens, ~/.git-credentials, another clone's .env), so the home is
// denied and only those are left readable.
//
// The denial is spelled as every entry beside the path to what is kept, level
// by level, rather than as `~` itself with exceptions: git takes the real
// path of its folder, which looks at each folder above it, and a sandbox
// that denies `~` denies that look too. Each tool's sandbox takes the list
// as it is: Claude Code's denyRead, and Codex's permission profile.
import { readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";

/** Toolchains and the agents' own shell snapshots, under the home: read, never written. */
export const TOOLCHAINS = [
  ".bun",
  ".gitconfig",
  // Not all of ~/.config/git or ~/.cargo: each keeps credentials beside its
  // settings (credentials, credentials.toml; the PR 68 review).
  ".config/git/config",
  ".config/git/ignore",
  ".config/git/attributes",
  ".local/bin",
  ".local/share/fnm",
  ".local/share/uv",
  ".local/share/pipx",
  ".local/share/mise",
  ".nvm",
  ".fnm",
  ".volta",
  ".deno",
  ".cargo/bin",
  ".cargo/registry",
  ".cargo/git",
  ".cargo/config.toml",
  ".rustup",
  "go",
  ".pyenv",
  ".rbenv",
  ".asdf",
  ".npm",
  // Caches, but not all of ~/.cache, which holds tokens too (huggingface).
  ".cache/uv",
  ".cache/pip",
  ".cache/go-build",
  ".cache/ms-playwright",
  ".claude/shell-snapshots",
  ".codex/shell_snapshots",
];

export type ListDir = (dir: string) => Promise<string[]>;

const listDir: ListDir = async (dir) => {
  try {
    return await readdir(dir);
  } catch {
    return [];
  }
};

/**
 * Every path in `home` that a run may not read: the entries beside each
 * folder on the way to a kept path, at every level, and everything else.
 * Paths outside the home are not this list's to keep or deny.
 */
export async function readDenials(o: {
  home: string;
  keep: readonly string[];
  list?: ListDir;
}): Promise<string[]> {
  const list = o.list ?? listDir;
  const kept = o.keep
    .map((path) => relative(o.home, path))
    .filter((rel) => rel !== "" && !rel.startsWith("..") && !rel.startsWith(sep));
  const denied: string[] = [];
  const walk = async (dir: string, below: string[][]): Promise<void> => {
    for (const name of (await list(dir)).sort()) {
      const under = below.filter((parts) => parts[0] === name);
      if (under.length === 0) {
        denied.push(join(dir, name));
        continue;
      }
      // Kept whole: the path itself is one a run reads.
      if (under.some((parts) => parts.length === 1)) continue;
      await walk(
        join(dir, name),
        under.map((parts) => parts.slice(1)),
      );
    }
  };
  // The home itself holds every kept path, or none: with none, all of it is denied.
  if (kept.length === 0) return [o.home];
  await walk(
    o.home,
    kept.map((rel) => rel.split(sep)),
  );
  return denied;
}
