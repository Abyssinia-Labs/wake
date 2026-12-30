// A run in Codex (`codex exec`), for an agent Codex paired (GAT-68). Codex
// has no command deny-list, so its fence is its sandbox, set as a permission
// profile (`codexFence`): it writes only in the worktree, reads nothing in
// the home but that, its clone's git folder and the toolchains, and has no
// network (the 2026-12-03 review, C2: with network on and the whole disk
// readable, a prompt could send ~/.ssh anywhere). A command Codex's rules
// allow outside its sandbox runs there with its hooks and all (WAK-13), so
// Wake commits, pushes and opens the pull request after the run (finish/). The rules ride at the head of the
// prompt, read from stdin: Codex takes no appended system prompt.
import { join } from "node:path";
import { type ClaudeResult, type ClaudeRun, rules, type Spawn, spawnClaude } from "../claude";
import { asData } from "../incident-rules";
import { runEnv, runGit } from "../launchers";
import { modelArgs } from "../models";
import { checkFence } from "./codex-check";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** A TOML string, as Codex's `-c` reads one: JSON's escapes are TOML's. */
function tomlString(v: string): string {
  return JSON.stringify(v);
}

/**
 * The run's sandbox as Codex configuration: a permission profile, `wake`,
 * that reads the disk but not what read-fence.ts denies in the home, writes
 * the worktree and the temporary folders only (never the clone's git folder,
 * whose config Wake's own git obeys: the PR 68 review), and has
 * no network, and the MCP server of the app's name switched off when it
 * points at another app (mcp-owner.ts).
 */
export function codexFence(o: ClaudeRun): string[] {
  const entries: [string, string][] = [
    [":root", "read"],
    ...(o.readDenials ?? []).map((path): [string, string] => [path, "none"]),
    [":tmpdir", "write"],
    // A check writes in the candidate, one below the folder it starts in, so
    // nothing of its own is left there. Codex guards only the .git of the
    // folder it starts in.
    ...(o.check
      ? ([
          [":workspace_roots", "read"],
          [o.check.folder, "write"],
          [join(o.check.folder, ".git"), "read"],
        ] as [string, string][])
      : ([[":workspace_roots", "write"]] as [string, string][])),
  ];
  const table = entries.map(([path, access]) => `${tomlString(path)}=${tomlString(access)}`);
  const off =
    o.mcpRefused && /^[A-Za-z0-9_-]+$/.test(o.mcpServer)
      ? ["-c", `mcp_servers.${o.mcpServer}.enabled=false`]
      : [];
  return [
    "-c",
    'default_permissions="wake"',
    "-c",
    `permissions.wake.filesystem={${table.join(",")}}`,
    ...off,
    ...(o.check ? checkFence(o.check) : []),
    // Its shell starts from the person's settings, not from the environment alone.
    ...Object.entries(runGit(o)).flatMap(([name, value]) => [
      "-c",
      `shell_environment_policy.set.${name}=${tomlString(value)}`,
    ]),
  ];
}

export function codexArgs(o: ClaudeRun): string[] {
  // A follow-up continues the thread. `exec resume` takes no --cd, so the
  // run's folder is where it is spawned.
  if (o.resume) {
    return [
      "codex",
      "exec",
      "resume",
      "--json",
      ...codexFence(o),
      "--skip-git-repo-check",
      ...modelArgs("codex", o.model),
      o.sessionId,
      "-",
    ];
  }
  return [
    "codex",
    "exec",
    "--json",
    "--cd",
    o.cwd,
    ...codexFence(o),
    // A room is not a git repository, and that is fine for it.
    "--skip-git-repo-check",
    // auto: Codex's own review decides; the others never ask, exec has no one to ask.
    ...(o.permissionMode === "auto" ? ["--approve-for-me"] : []),
    ...modelArgs("codex", o.model),
    "-",
  ];
}

export function codexPrompt(o: ClaudeRun): string {
  const said = o.check ? asData(o.prompt) : o.prompt;
  return `${rules({ ...o, tool: "codex" })}\n\n---\n\n${said}`;
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** One `codex exec --json` line as a log line, or null. */
export function describeCodexEvent(line: string): string | null {
  let event: unknown;
  try {
    event = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(event)) return null;
  if (event.type === "thread.started") return "began";
  if (event.type === "turn.completed") return "finished";
  if (event.type === "turn.failed") return "stopped with an error";
  if (event.type !== "item.completed" || !isRecord(event.item)) return null;
  const item = event.item;
  switch (item.type) {
    case "agent_message":
      return typeof item.text === "string" ? `said: ${oneLine(item.text, 140)}` : null;
    case "command_execution":
      return typeof item.command === "string"
        ? `command: ${oneLine(item.command, 100)}`
        : "command";
    case "mcp_tool_call":
      return typeof item.tool === "string" ? `${item.tool}` : "tool call";
    case "file_change":
      return "edited files";
    default:
      return null;
  }
}

export async function runCodex(o: ClaudeRun, spawn: Spawn = spawnClaude): Promise<ClaudeResult> {
  let failure: string | null = null;
  let finished = false;
  let last: string | undefined;
  // Codex can finish a turn (and exit zero) after a refused MCP call.
  // Only a successful retry on the same server and tool resolves it.
  const blocked = new Set<string>();
  const env = runEnv(o.bin, runGit(o));
  const done = await spawn(codexArgs(o), {
    cwd: o.cwd,
    ...(env ? { env } : {}),
    stdin: codexPrompt(o),
    timeoutMs: o.timeoutMs,
    ...(o.check ? { leaveNothing: true } : {}),
    ...(o.signal ? { signal: o.signal } : {}),
    onLine: (line) => {
      try {
        const event: unknown = JSON.parse(line);
        if (isRecord(event)) {
          if (event.type === "thread.started" && typeof event.thread_id === "string") {
            o.onSession?.(event.thread_id);
          }
          if (event.type === "item.completed" && isRecord(event.item)) {
            const call = event.item;
            if (call.type === "agent_message" && typeof call.text === "string") last = call.text;
            if (call.type === "mcp_tool_call") {
              const key = JSON.stringify([call.server, call.tool]);
              const result = isRecord(call.result) ? call.result : {};
              if (
                call.status === "failed" ||
                call.error != null ||
                result.isError === true ||
                result.is_error === true
              )
                blocked.add(key);
              else if (call.status === "completed" && call.server && call.tool) blocked.delete(key);
            }
          }
          if (event.type === "turn.completed") finished = true;
          if (event.type === "turn.failed") {
            const error = isRecord(event.error) ? event.error.message : undefined;
            failure = typeof error === "string" ? error : "Codex stopped with an error.";
          }
        }
      } catch {
        // Not a JSON line: Codex said something else on stdout; nothing to read.
      }
      const said = describeCodexEvent(line);
      if (said && !(said === "finished" && blocked.size)) o.onEvent?.(said);
    },
  });
  if (done.timedOut) {
    return { ok: false, reason: `Stopped after ${Math.round(o.timeoutMs / 60_000)} minutes.` };
  }
  if (failure) return { ok: false, reason: String(failure).slice(0, 300) };
  if (done.code !== 0 || !finished) return { ok: false, reason: `codex exited ${done.code}.` };
  if (blocked.size)
    return {
      ok: false,
      reason: "A Codex tool call failed. Check the connection and tool approvals before retrying.",
    };
  return { ok: true, ...(last === undefined ? {} : { said: last }) };
}
