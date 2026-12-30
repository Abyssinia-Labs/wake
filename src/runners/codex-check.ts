// What a check's Codex may not use, on top of its sandbox (codex.ts). The
// sandbox keeps the shell from the network and from git's folder, but an
// MCP server, a ChatGPT connector, a plugin or a browser runs outside it
// with the person's own sign-in: a GitHub one could push to the branch or
// merge it. So a check has its app's server and no other.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Shareable } from "../errors";
import { belongsTo } from "../mcp-owner";

/** Codex's own ways out of the sandbox, by its features' names; one an older Codex lacks is ignored. */
const FEATURES = [
  "apps",
  "plugins",
  "remote_plugin",
  "browser_use",
  "browser_use_external",
  "computer_use",
];

/**
 * The MCP servers the person's Codex has that aren't the app's: not of its
 * name, nor at its address under another (`gatherd-2`). Throws when Wake
 * can't tell.
 */
export async function otherServers(
  app: { name: string; domain: string },
  home: string = homedir(),
): Promise<string[]> {
  const file = join(process.env.CODEX_HOME ?? join(home, ".codex"), "config.toml");
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return [];
    throw unreadable();
  }
  let config: unknown;
  try {
    config = Bun.TOML.parse(text);
  } catch {
    throw unreadable();
  }
  const servers = (config as { mcp_servers?: unknown }).mcp_servers;
  if (typeof servers !== "object" || servers === null) return [];
  // One of the app's name that points elsewhere is refused already (mcp-owner.ts).
  const others = Object.entries(servers)
    .filter(([name, one]: [string, { url?: unknown } | null]) => {
      const url = one?.url;
      return name !== app.name && !(typeof url === "string" && belongsTo(url, app.domain));
    })
    .map(([name]) => name);
  // One Wake can't name in a setting, it can't switch off.
  if (!others.every((name) => /^[A-Za-z0-9_-]+$/.test(name))) throw unreadable();
  return others;
}

function unreadable(): Shareable {
  return new Shareable(
    "Wake couldn't read which MCP servers Codex has here, so it won't run a check, which may use only its app's.",
  );
}

/**
 * What switches the rest off, for a check's `codex exec`. A command that the
 * person's or the branch's own rules allow runs outside the sandbox, so with
 * one for `git push` a check could push: it has no rules at all.
 */
export function checkFence(others: readonly string[]): string[] {
  return [
    "--ignore-rules",
    ...[
      ...FEATURES.map((name) => `features.${name}=false`),
      ...others.map((name) => `mcp_servers.${name}.enabled=false`),
    ].flatMap((setting) => ["-c", setting]),
  ];
}
