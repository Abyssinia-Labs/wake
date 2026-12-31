// Every process Wake starts goes through here, as an argument list and
// never a shell string, so nothing an app sends is ever parsed by a shell.

import { finishWithin } from "./proc-end";
import { isClosed } from "./run-groups";

export type Result = { code: number; stdout: string; stderr: string };
export type ExecOptions = {
  cwd?: string;
  /** On top of the listener's environment. */
  env?: Record<string, string>;
  /** Ended after this long, as a failure; for as long as it takes when absent. */
  timeoutMs?: number;
  /** What it reads, to the end; nothing when absent. */
  stdin?: string;
};
export type Exec = (cmd: string[], options?: ExecOptions) => Promise<Result>;

/** What `timeout` exits with for a command it ended. */
const TIMED_OUT: Result = { code: 124, stdout: "", stderr: "It took too long, so Wake ended it." };

/** For one asked for once the listener is stopping (run-groups.ts). */
const CLOSED: Result = { code: 143, stdout: "", stderr: "Wake is stopping, so it starts nothing." };

export const exec: Exec = async (cmd, options) => {
  if (isClosed()) return CLOSED;
  const proc = Bun.spawn(cmd, {
    cwd: options?.cwd,
    // One with a time limit is ended with all it started (proc-end.ts).
    detached: options?.timeoutMs !== undefined,
    ...(options?.env ? { env: { ...process.env, ...options.env } } : {}),
    ...(options?.stdin === undefined ? {} : { stdin: new Blob([options.stdin]) }),
    stdout: "pipe",
    stderr: "pipe",
  });
  const done = Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]).then(([stdout, stderr, code]) => ({ code, stdout, stderr }));
  if (options?.timeoutMs === undefined) return await done;
  const { value, timedOut } = await finishWithin(proc, done, { timeoutMs: options.timeoutMs });
  return value === null || timedOut ? TIMED_OUT : value;
};

export class CommandError extends Error {
  constructor(cmd: string[], result: Result) {
    const why = result.stderr.trim().split("\n").at(-1) ?? "";
    super(`${cmd.slice(0, 3).join(" ")} failed (${result.code})${why ? `: ${why}` : ""}`);
    this.name = "CommandError";
  }
}

/** git, with its output trimmed, throwing on a non-zero exit. */
export async function git(run: Exec, args: string[], cwd?: string): Promise<string> {
  const cmd = ["git", ...args];
  const result = await run(cmd, { cwd });
  if (result.code !== 0) throw new CommandError(cmd, result);
  return result.stdout.trim();
}

/** git, for a question whose answer is its exit code. */
export async function gitOk(run: Exec, args: string[], cwd?: string): Promise<boolean> {
  return (await run(["git", ...args], { cwd })).code === 0;
}
