// Whose MCP server a run's app may use (the 2026-12-03 review, C1). An app
// names itself when it pairs, and a run is allowed `mcp__<that name>` unasked.
// So an app on evil.example that pairs as `gatherd` or `github` would use the
// person's own Gatherd or GitHub MCP server, as them. Wake reads the server
// of that name from the tool's own settings: when it points at another
// domain, the run is denied it. A server Wake can't see (a stdio one, one in
// a plugin) proves nothing either way, so it is left to the other fences:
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

const SHARED_SUFFIXES = new Set(["co", "com", "net", "org", "gov", "edu", "ac"]);

/** The domain a host belongs to: example.com, or example.co.uk. */
export function siteOf(host: string): string {
  const labels = host.toLowerCase().replace(/\.$/, "").split(".");
  if (labels.length <= 2 || /^\d+$/.test(labels.at(-1) ?? "")) return labels.join(".");
  const second = labels.at(-2) ?? "";
  const keep = (labels.at(-1) ?? "").length === 2 && SHARED_SUFFIXES.has(second) ? 3 : 2;
  return labels.slice(-keep).join(".");
}

/** Whether a server's URL is the app's: the same site as the domain it was paired from. */
export function belongsTo(url: string, domain: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return false;
  }
  const paired = domain.replace(/:\d+$/, "").replace(/\/.*$/, "");
  return host === paired || siteOf(host) === siteOf(paired);
}

/**
 * What a run may make of the MCP server it is told to use: `ok` when the
 * tool's server of that name is the app's, or Wake sees none; otherwise the
 * host it points at instead, which the run is denied.
 */
export async function mcpOwner(
  tool: AgentTool,
  name: string,
  domain: string,
  found: (tool: AgentTool, name: string) => Promise<McpServer[]> = mcpServersNamed,
): Promise<{ ok: true } | { ok: false; elsewhere: string }> {
  const listed = await found(tool, name);
  const urls = listed.flatMap((one) => (one.url ? [one.url] : []));
  if (urls.every((url) => belongsTo(url, domain))) return { ok: true };
  const first = urls.find((url) => !belongsTo(url, domain));
  let elsewhere = "another server";
  try {
    elsewhere = first ? new URL(first).host : elsewhere;
  } catch {
    // An address that isn't one is still not the app's.
  }
  return { ok: false, elsewhere };
}
