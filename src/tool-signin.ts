// Whether each agent tool is signed in, asked of the tool itself. A tool
// whose login expired starts and fails in a second, which the app showed as
// a run that broke for no reason (the first real run, 2026-12-03). Asked
// once at the start of a run, one short process, and by `wakectl doctor`.
import type { AgentTool } from "./contract";
import type { Exec } from "./exec";
import { TOOL_NAMES } from "./tools";

/** How a person signs each tool in, on the machine Wake runs on. */
export const SIGN_IN: Record<AgentTool, string> = {
  claude: "claude auth login",
  codex: "codex login",
  cursor: "cursor-agent login",
};

const ASK: Record<AgentTool, string[]> = {
  claude: ["claude", "auth", "status"],
  codex: ["codex", "login", "status"],
  cursor: ["cursor-agent", "status"],
};

/**
 * True or false when the tool says, null when it doesn't: an older tool
 * without the command, or an answer Wake can't read, never stops a run.
 */
export async function toolSignedIn(run: Exec, tool: AgentTool): Promise<boolean | null> {
  let said: { code: number; stdout: string; stderr: string };
  try {
    said = await run(ASK[tool]);
  } catch {
    return null;
  }
  const text = `${said.stdout}\n${said.stderr}`;
  if (tool === "claude") {
    try {
      const status: unknown = JSON.parse(said.stdout);
      if (typeof status === "object" && status !== null && "loggedIn" in status) {
        return typeof status.loggedIn === "boolean" ? status.loggedIn : null;
      }
    } catch {
      // Not JSON: an older Claude Code.
    }
    return null;
  }
  if (/not (logged|signed) in|not authenticated/i.test(text)) return false;
  if (tool === "codex") return said.code === 0 && /logged in/i.test(text) ? true : null;
  return /logged in/i.test(text) ? true : null;
}

/** What the app hears when a run can't start because its tool is signed out. */
export function signedOutReason(tool: AgentTool): string {
  return `${TOOL_NAMES[tool]} isn't signed in on the machine Wake runs on, so the run didn't start. Sign it in there with ${SIGN_IN[tool]}, then ask again.`;
}
