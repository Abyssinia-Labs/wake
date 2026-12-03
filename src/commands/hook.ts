// `wakectl hook bash`: Claude Code's PreToolUse hook in a run's settings
// (fence.ts). It reads the tool call Claude Code is about to make and
// refuses a shell line that starts a run tool with anything around it
// (run-line.ts). Exit 2 is Claude Code's "block, and tell the agent why".
import { refuseRunLine } from "../run-line";

export function commandOf(input: unknown): string | null {
  if (typeof input !== "object" || input === null) return null;
  const call = input as { tool_name?: unknown; tool_input?: { command?: unknown } };
  return call.tool_name === "Bash" && typeof call.tool_input?.command === "string"
    ? call.tool_input.command
    : null;
}

export async function hook(kind: string | undefined): Promise<void> {
  if (kind !== "bash") throw new Error("usage: wakectl hook bash");
  let input: unknown = null;
  try {
    input = JSON.parse(await Bun.stdin.text());
  } catch {
    // A call it can't read is refused, never let by (the PR 68 review, round 2).
    process.stderr.write("Wake couldn't read this tool call, so it isn't run.\n");
    process.exit(2);
  }
  const command = commandOf(input);
  const why = command === null ? null : refuseRunLine(command);
  if (why) {
    process.stderr.write(`${why}\n`);
    process.exit(2);
  }
}

export type HookCommand = { command: string; args: string[] };

/**
 * This Wake as a program and the arguments that start it, by its own path,
 * with no bunfig or .env from the worktree: the hook, and the launchers a
 * run's `wakectl` finds first (launchers.ts).
 */
export function selfCommand(exe: string = process.execPath, main: string = Bun.main): HookCommand {
  // A compiled wakectl is its own program; otherwise Bun runs this file.
  const compiled = main.startsWith("/$bunfs/") || main.startsWith("B:/~BUN/");
  return compiled
    ? { command: exe, args: [] }
    : { command: exe, args: ["--config=/dev/null", "--no-env-file", main] };
}

/** The hook as a program and its arguments, so no shell reads it. */
export function hookCommand(exe: string = process.execPath, main: string = Bun.main): HookCommand {
  const self = selfCommand(exe, main);
  return { command: self.command, args: [...self.args, "hook", "bash"] };
}
