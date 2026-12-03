// Whose MCP server a run's app may use (the 2026-12-03 review, C1). An app
// names itself when it pairs, and a run is allowed `mcp__<that name>` unasked.
// So an app on evil.example that pairs as `gatherd` or `github` would use the
// person's own Gatherd or GitHub MCP server, as them. Wake reads the server
// of that name from the tool's own settings: when it points at another
// domain, or is a program on this machine, the run is denied it. A server
// Wake can't see (one in a plugin) proves nothing either way, so it is left
// to the other fences:
// one app name per domain at pairing, and rooms and history kept per domain.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "./contract";

export type McpServer = { url?: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function servers(table: unknown, name: string): McpServer[] {
  if (!isRecord(table)) return [];
  const one = table[name];
  if (!isRecord(one)) return [];
  return [typeof one.url === "string" ? { url: one.url } : {}];
}

async function json(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

/** Every server of that name the tool's settings define, in any scope Wake can read. */
export async function mcpServersNamed(
  tool: AgentTool,
  name: string,
  home: string = homedir(),
): Promise<McpServer[]> {
  if (tool === "codex") {
    try {
      const raw = await readFile(
        join(process.env.CODEX_HOME ?? join(home, ".codex"), "config.toml"),
        "utf8",
      );
      const parsed: unknown = Bun.TOML.parse(raw);
      return servers(isRecord(parsed) ? parsed.mcp_servers : null, name);
    } catch {
      return [];
    }
  }
  if (tool === "cursor") {
    const config = await json(join(home, ".cursor", "mcp.json"));
    return servers(isRecord(config) ? config.mcpServers : null, name);
  }
  // Claude Code: the user's servers, and each project's local ones.
  const config = await json(join(home, ".claude.json"));
  if (!isRecord(config)) return [];
  const found = servers(config.mcpServers, name);
  if (isRecord(config.projects)) {
    for (const project of Object.values(config.projects)) {
      if (isRecord(project)) found.push(...servers(project.mcpServers, name));
    }
  }
  return found;
}

/**
 * Whether a server's URL is the app's: the domain it was paired from, or a
 * host under it (mcp.gatherd.dev for gatherd.dev). Never a sibling: two
 * hosts that share a parent can be two people's (evil.vercel.app and
 * notes.vercel.app; the PR 68 review).
 */
export function belongsTo(url: string, domain: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  const paired = domain.toLowerCase().replace(/:\d+$/, "").replace(/\/.*$/, "");
  return host === paired || host.endsWith(`.${paired}`);
}

/**
 * What a run may make of the MCP server it is told to use: `ok` when the
 * tool's server of that name is the app's, or Wake sees none; otherwise where
 * it points instead (another host, or a program here), which the run is denied.
 */
export async function mcpOwner(
  tool: AgentTool,
  name: string,
  domain: string,
  found: (tool: AgentTool, name: string) => Promise<McpServer[]> = mcpServersNamed,
): Promise<{ ok: true } | { ok: false; elsewhere: string }> {
  const listed = await found(tool, name);
  // A server with no address (a local program: postgres, playwright) is
  // never an app's on the internet, so it is never the run's (the PR 68 review).
  if (listed.every((one) => one.url !== undefined && belongsTo(one.url, domain))) {
    return { ok: true };
  }
  const first = listed.find((one) => one.url === undefined || !belongsTo(one.url, domain));
  if (first?.url === undefined) return { ok: false, elsewhere: "a program on this machine" };
  let elsewhere = "another server";
  try {
    elsewhere = new URL(first.url).host;
  } catch {
    // An address that isn't one is still not the app's.
  }
  return { ok: false, elsewhere };
}
