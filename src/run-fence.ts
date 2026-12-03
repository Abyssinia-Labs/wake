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
import { dirname, join, relative } from "node:path";
import { writeJson } from "./config";
import { isBranch, isRepo } from "./contract";

export type FenceRecord = {
  /** The worktree, as realpath gives it. */
  cwd: string;
  /** The worktree's own git folder (`.git/worktrees/<name>`) and the clone's. */
  gitDir: string;
  commonDir: string;
  repo: string;
  branch: string;
  defaultBranch: string;
  /** The app's domain, for the log. */
  domain: string;
  /** git and gh by absolute path, and the listener's PATH: a run's own PATH is the run's. */
  git: string;
  gh: string | null;
  path: string;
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

/**
 * The files whose settings a push or a fetch obeys: the clone's config, the
 * worktree's own, and the pointers between them. A run that changed one
 * (core.sshCommand, a remote's URL, an insteadOf) would steer the person's
 * credentials, so a tool refuses when any differs from before the run.
 */
export async function configHash(
  o: Pick<FenceRecord, "cwd" | "gitDir" | "commonDir">,
): Promise<string> {
  const hash = createHash("sha256");
  for (const file of [
    join(o.commonDir, "config"),
    join(o.gitDir, "config.worktree"),
    join(o.gitDir, "commondir"),
    join(o.gitDir, "gitdir"),
    join(o.cwd, ".git"),
  ]) {
    let text = "";
    try {
      text = await readFile(file, "utf8");
    } catch {
      text = "\0absent";
    }
    hash.update(`${file}\n${text}\n`);
  }
  return hash.digest("hex");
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
  if (r.gh !== null && typeof r.gh !== "string") return null;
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

/** Whether `path` is the folder `root` or inside it. */
export function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith("/"));
}
