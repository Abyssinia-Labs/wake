// What a check's Codex may use, on top of its sandbox (codex.ts), and what
// Wake saw it do. The sandbox keeps the shell from the network and from
// git's folder, but an MCP server, a ChatGPT connector, a plugin or a
// browser runs outside it with the person's own sign-in: a GitHub one could
// push to the branch or merge it. So a check has the tools its summons
// names, of its app's server, and no others.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Shareable } from "../errors";
import { belongsTo } from "../mcp-owner";

/**
 * Codex's own ways out of the sandbox, and what would bring it words from
 * elsewhere, by its features' names; one an older Codex lacks is ignored.
 */
const FEATURES = [
  "apps",
  "plugins",
  "remote_plugin",
  "browser_use",
  "browser_use_external",
  "in_app_browser",
  "computer_use",
  "image_generation",
  "memories",
  "multi_agent",
  "multi_agent_v2",
  "skill_mcp_dependency_install",
  "tool_suggest",
];

/** The MCP servers of the person's Codex: the app's, and the rest. */
export type CheckServers = { own: string[]; others: string[] };

/**
 * Which of the person's MCP servers are the app's, by its name or at its
 * address under another (`gatherd-2`). Throws when Wake can't tell.
 */
export async function checkServers(
  app: { name: string; domain: string },
  home: string = homedir(),
): Promise<CheckServers> {
  const file = join(process.env.CODEX_HOME ?? join(home, ".codex"), "config.toml");
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return { own: [], others: [] };
    throw unreadable();
  }
  let config: unknown;
  try {
    config = Bun.TOML.parse(text);
  } catch {
    throw unreadable();
  }
  const servers = (config as { mcp_servers?: unknown }).mcp_servers;
  if (typeof servers !== "object" || servers === null) return { own: [], others: [] };
  const found: CheckServers = { own: [], others: [] };
  for (const [name, one] of Object.entries(servers)) {
    // One Wake can't name in a setting, it can't switch off.
    if (!/^[A-Za-z0-9_-]+$/.test(name)) throw unreadable();
    const url: unknown = one?.url;
    // One of the app's name that points elsewhere is refused already (mcp-owner.ts).
    const own = name === app.name || (typeof url === "string" && belongsTo(url, app.domain));
    found[own ? "own" : "others"].push(name);
  }
  return found;
}

function unreadable(): Shareable {
  return new Shareable(
    "Wake couldn't read which MCP servers Codex has here, so it won't run a check, which may use only its app's.",
  );
}

/**
 * A check's `codex exec`, on top of the sandbox: which tools it has, and
 * that no document of a project reaches it as instructions (it starts
 * outside the candidate too, check-worktree.ts). A command that the person's
 * own rules allow runs outside the sandbox, so with one for `git push` a
 * check could push: it has no rules at all.
 */
export function checkFence(
  o: CheckServers & { tools: readonly string[]; schema: string },
): string[] {
  // Its app's server too, when the summons names no tool of it.
  const off = o.tools.length === 0 ? [...o.others, ...o.own] : o.others;
  const on = o.tools.length === 0 ? [] : o.own;
  return [
    "--ignore-rules",
    "--output-schema",
    o.schema,
    ...[
      ...FEATURES.map((name) => `features.${name}=false`),
      // An agent of its own would run commands Wake doesn't see.
      "agents.enabled=false",
      'web_search="disabled"',
      "project_doc_max_bytes=0",
      ...off.map((name) => `mcp_servers.${name}.enabled=false`),
      ...on.map((name) => `mcp_servers.${name}.enabled_tools=${JSON.stringify(o.tools)}`),
    ].flatMap((setting) => ["-c", setting]),
  ];
}

/** A command Codex ran to its end, and an app's tool it called, as its own events say. */
export type CommandRun = { command: string; exit: number };
export type AppCall = { server: string; tool: string; ok: boolean };
export type Seen = { commands: CommandRun[]; calls: AppCall[] };

/** Whether an `mcp_tool_call` item did what it was called for. */
export function callFailed(item: Record<string, unknown>): boolean {
  const result = (item.result ?? {}) as Record<string, unknown>;
  return (
    item.status === "failed" ||
    item.error != null ||
    result.isError === true ||
    result.is_error === true
  );
}

/** Adds one completed item of Codex's to what Wake saw. */
export function see(seen: Seen, item: Record<string, unknown>): void {
  if (item.type === "command_execution") {
    if (typeof item.command !== "string" || !Number.isInteger(item.exit_code)) return;
    seen.commands.push({ command: item.command, exit: Number(item.exit_code) });
  }
  if (item.type === "mcp_tool_call") {
    if (typeof item.server !== "string" || typeof item.tool !== "string") return;
    const ok = item.status === "completed" && !callFailed(item);
    seen.calls.push({ server: item.server, tool: item.tool, ok });
  }
}
