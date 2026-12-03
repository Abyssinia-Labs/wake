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
    // Not a tool call: nothing to refuse.
  }
  const command = commandOf(input);
  const why = command === null ? null : refuseRunLine(command);
  if (why) {
    process.stderr.write(`${why}\n`);
    process.exit(2);
  }
}

/** The hook's command line: this Wake, by its own path, with no bunfig or .env from the worktree. */
export function hookCommand(exe: string = process.execPath, main: string = Bun.main): string {
  const quote = (v: string): string => `'${v.replaceAll("'", "'\\''")}'`;
  // A compiled wakectl is its own program; otherwise Bun runs this file.
  const compiled = main.startsWith("/$bunfs/") || main.startsWith("B:/~BUN/");
  return compiled
    ? `${quote(exe)} hook bash`
    : `${quote(exe)} --config=/dev/null --no-env-file ${quote(main)} hook bash`;
}
