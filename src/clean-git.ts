// Wake's own git and gh for a run's worktree, with the person's sign-in and
// an environment Wake picks: nothing a branch's .env or the shell Wake was
// started from says to git through GIT_* (a trace file, another config, an
// ssh command) reaches it. An error is an error here: only exit code 1,
// which is git's plain "no", comes back as null.
import { userInfo } from "node:os";
import type { Exec } from "./exec";
import { finishWithin } from "./proc-end";
import type { FenceRecord } from "./run-fence";
import { isClosed } from "./run-groups";
import { SAFE_GIT } from "./run-tools";

/** Long enough for a big repository or a slow network; a hung command never holds a run's place. */
const TIMEOUT_MS = 3 * 60_000;

/** The environment a run tool's git or gh gets: none of the run's GIT_* or GH_* choices. */
const UNCLEAN = /^(GIT_|GH_|GITHUB_|XDG_|BUN_|DYLD_|LD_|SSH_ASKPASS$|BROWSER$|PAGER$|HOME$)/;

/** What a run's record says about running git; `signal` stops the child when the run is stopped. */
export type GitAt = Pick<FenceRecord, "git" | "gitDir" | "commonDir" | "path" | "xdg"> & {
  signal?: AbortSignal;
};

/**
 * Commits with the parents they really have. A clone can hold replacements
 * and grafts, which git shows in their place; what Wake decides from the
 * history, GitHub must see the same (the third PR 80 review, item 2).
 */
export const REAL_HISTORY = {
  GIT_NO_REPLACE_OBJECTS: "1",
  GIT_GRAFT_FILE: "/dev/null/none",
} as const;

export function cleanEnv(
  r: Pick<FenceRecord, "path" | "xdg">,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    // HOME and XDG_* choose which git and gh config is read, and a branch's
    // .env could once set them (the PR 68 review); DYLD_/LD_ what is loaded.
    if (value === undefined || UNCLEAN.test(key)) continue;
    out[key] = value;
  }
  out.HOME = userInfo().homedir;
  // The listener's, so git and gh find the settings and ignore file the person keeps there.
  if (r.xdg) out.XDG_CONFIG_HOME = r.xdg;
  out.PATH = r.path;
  out.GIT_TERMINAL_PROMPT = "0";
  Object.assign(out, REAL_HISTORY);
  out.GH_PROMPT_DISABLED = "1";
  out.GH_NO_UPDATE_NOTIFIER = "1";
  return out;
}

export type Spawned = { code: number; stdout: Buffer; stderr: string };

/** A command with an environment of its own and, for text from an agent, its stdin; ended with all it started. */
export async function spawn(
  cmd: string[],
  o: { cwd: string; env: Record<string, string>; stdin?: string; signal?: AbortSignal | undefined },
): Promise<Spawned> {
  const none = { stdout: Buffer.alloc(0) };
  if (isClosed()) {
    return { ...none, code: 143, stderr: "Wake is stopping, so it starts nothing." };
  }
  const proc = Bun.spawn(cmd, {
    cwd: o.cwd,
    env: o.env,
    detached: true,
    stdin: o.stdin === undefined ? "ignore" : new Blob([o.stdin]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const done = Promise.all([
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]).then(([stdout, stderr, code]) => ({ code, stdout: Buffer.from(stdout), stderr }));
  const { value, timedOut } = await finishWithin(proc, done, {
    timeoutMs: TIMEOUT_MS,
    ...(o.signal ? { signal: o.signal } : {}),
  });
  if (value === null || timedOut) {
    return { ...none, code: 124, stderr: "It was stopped or took too long, so Wake ended it." };
  }
  return value;
}

/** `git` for what takes an Exec (commit.ts): Wake's own, whatever the listener was started with. */
export const cleanExec =
  (r: GitAt): Exec =>
  async (cmd, how) => {
    const done = await spawn([r.git, ...SAFE_GIT, ...cmd.slice(1)], {
      cwd: how?.cwd ?? r.commonDir,
      env: { ...cleanEnv(r), ...how?.env },
      signal: r.signal,
    });
    return { ...done, stdout: done.stdout.toString("utf8") };
  };

/** What went wrong in git's words: its first complaint, since advice and usage may follow. */
export function complaint(text: string): string {
  return text.match(/^(?:fatal|error): .*$/m)?.[0] ?? lastLine(text);
}

export function lastLine(text: string): string {
  return text.trim().split("\n").at(-1) ?? "";
}

/** Git in the worktree's real git folder, hooks off, started away from the worktree. */
export async function cleanGit(r: GitAt, args: string[], stdin?: string): Promise<string | null> {
  const done = await spawn([r.git, ...SAFE_GIT, "--git-dir", r.gitDir, ...args], {
    cwd: r.commonDir,
    env: cleanEnv(r),
    signal: r.signal,
    ...(stdin === undefined ? {} : { stdin }),
  });
  if (done.code === 1) return null;
  if (done.code !== 0) throw new Error(`git ${args[0]} failed: ${complaint(done.stderr)}`);
  return done.stdout.toString("utf8").trim();
}
