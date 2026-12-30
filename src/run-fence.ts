// What Wake's run tools (`wakectl push`, `fetch`, `gh`, `read`) know about
// the run they serve, written by the listener before the agent starts and
// read by the tools, which run outside the agent's sandbox. Each is a fixed
// command for the run's own repository and branch, so nothing the agent
// types can point the person's git or gh sign-in anywhere else (the
// 2026-12-03 review, C3).
//
// The record lives in Wake's own folder, found from the account's home in
// the password database, never from $HOME or $WAKE_HOME: a run could set
// those to a folder of its own and write a record that names another repo.
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath } from "node:fs/promises";
import { userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { cleanGit, type GitAt } from "./clean-git";
import { writeJson } from "./config";
import { isBranch, isCommit, isRepo } from "./contract";
import { messageOf } from "./log";
import { fileIfAny, isAbsent } from "./read-file";
import { Refused } from "./run-tools";
import { pointersHold } from "./worktree-pointers";

export type FenceRecord = {
  /** The worktree, as realpath gives it. */
  cwd: string;
  /** The worktree's own git folder (`.git/worktrees/<name>`) and the clone's. */
  gitDir: string;
  commonDir: string;
  repo: string;
  branch: string;
  defaultBranch: string;
  /** The commit this folder is a check of (check-worktree.ts): no run tool works in one. */
  check?: string;
  /** The app's domain, for the log. */
  domain: string;
  /** git and gh by absolute path, and the listener's PATH: a run's own PATH is the run's. */
  git: string;
  gh: string | null;
  path: string;
  /** The listener's $XDG_CONFIG_HOME, where git and gh keep the person's settings when it is set. */
  xdg?: string;
  /** The message file that was in the worktree before the run, so it is never taken for the run's (finish/message.ts). */
  message?: string;
  /** The run's branch on GitHub when the run began, or its own last push; "" when it wasn't there. */
  remote?: string;
  /** Where Wake pushes a Codex run's branch, settled before the run (branch-repository.ts). */
  address?: string;
  /** The commit a Codex run's branch began at, when GitHub has or had it (branch-repository.ts). */
  published?: string;
  /** The git config a push reads, as it was before the agent started. */
  configHash: string;
};

/**
 * Where the records are: Wake's folder under the account's real home, the
 * one Wake uses unless $WAKE_HOME or $XDG_CONFIG_HOME moves it. Run tools
 * read only here, so a Wake moved by $WAKE_HOME (a test, a second Wake)
 * has run tools that refuse.
 */
export function fenceDir(platform: string = process.platform): string {
  const home = userInfo().homedir;
  return platform === "darwin"
    ? join(home, "Library", "Application Support", "Wake", "fences")
    : join(home, ".config", "wake", "fences");
}

function fileFor(dir: string, cwd: string): string {
  return join(dir, `${createHash("sha256").update(cwd).digest("hex").slice(0, 32)}.json`);
}

/** Every setting git obeys in the worktree, with the file each is from: included files' too. */
async function settings(o: GitAt): Promise<string> {
  return (await cleanGit(o, ["config", "--null", "--list", "--show-origin"])) ?? "";
}

/**
 * The settings a push or a fetch obeys, and the pointers that say whose they
 * are. A run that changed one (core.sshCommand, a remote's URL, an
 * insteadOf) would steer the person's credentials, so a tool refuses when
 * any differs from before the run. As git reads them, not file by file: a
 * file the config includes counts too (the PR 80 review, item 3). Not what
 * Wake itself keeps there of a branch: another run may begin meanwhile.
 */
export async function configHash(
  o: GitAt & Pick<FenceRecord, "cwd">,
  listed?: string,
): Promise<string> {
  const hash = createHash("sha256");
  for (const file of [join(o.gitDir, "commondir"), join(o.gitDir, "gitdir"), join(o.cwd, ".git")]) {
    const text = await fileIfAny(file);
    hash.update(`${file}\n${text ?? "\0absent"}\n`);
  }
  const all = (listed ?? (await settings(o))).split("\0");
  const own = (i: number): boolean =>
    /^branch\.[^\n]+\.(wakerepository|wakepushed)\n/.test(all[i | 1] ?? "");
  hash.update(all.filter((_, i) => !own(i)).join("\0"));
  return hash.digest("hex");
}

export type Setting = { key: string; value: string | null };

/**
 * The clone's git settings, once they are as the run began with; Refused
 * otherwise. What is checked is what is returned: a second look could find
 * another state (the third PR 80 review).
 */
export async function heldSettings(r: FenceRecord & GitAt): Promise<Setting[]> {
  const listed = await settings(r);
  const held = await settingsHeld(r, listed);
  if (held) throw new Refused(held);
  // By turns the file a setting is in, and the setting.
  return listed
    .split("\0")
    .filter((_, i) => i % 2 === 1)
    .map((entry) => {
      const at = entry.indexOf("\n");
      return at < 0
        ? { key: entry, value: null }
        : { key: entry.slice(0, at), value: entry.slice(at + 1) };
    });
}

/** Why Wake's git shouldn't run in a worktree after its run; null when all is as it was. */
export async function settingsHeld(r: FenceRecord, known?: string): Promise<string | null> {
  try {
    await pointersHold(r);
  } catch (error) {
    return messageOf(error);
  }
  const listed = known ?? (await settings(r));
  if ((await configHash(r, listed)) !== r.configHash) {
    return "the repository's git settings changed during the run";
  }
  // One in the worktree could still change after this look at it.
  for (const entry of listed.split("\0")) {
    if (!entry.startsWith("file:")) continue;
    const file = resolve(r.commonDir, entry.slice("file:".length));
    const real = await realpath(file).catch((error: unknown) => {
      if (isAbsent(error)) return file;
      throw error;
    });
    if (real.startsWith(`${r.cwd}/`))
      return "the clone's git settings include a file of the worktree";
  }
  return null;
}

export async function writeFence(dir: string, record: FenceRecord): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeJson(fileFor(dir, record.cwd), record);
}

function asRecord(v: unknown): FenceRecord | null {
  if (typeof v !== "object" || v === null) return null;
  const r = v as Record<string, unknown>;
  const strings = ["cwd", "gitDir", "commonDir", "domain", "git", "path", "configHash"];
  if (!strings.every((key) => typeof r[key] === "string")) return null;
  if (!isRepo(r.repo) || !isBranch(r.branch) || !isBranch(r.defaultBranch)) return null;
  if (r.check !== undefined && !isCommit(r.check)) return null;
  if (r.gh !== null && typeof r.gh !== "string") return null;
  for (const key of ["xdg", "message", "remote", "address", "published"]) {
    if (r[key] !== undefined && typeof r[key] !== "string") return null;
  }
  return r as FenceRecord;
}

/** The record of the worktree `from` is in, or null when it is in none Wake fenced. */
export async function findFence(dir: string, from: string): Promise<FenceRecord | null> {
  let at: string;
  try {
    at = await realpath(from);
  } catch {
    return null;
  }
  for (;;) {
    try {
      const record = asRecord(JSON.parse(await readFile(fileFor(dir, at), "utf8")));
      if (record && record.cwd === at) return record;
    } catch {
      // No record for this folder: look in the one above.
    }
    const up = dirname(at);
    if (up === at) return null;
    at = up;
  }
}
