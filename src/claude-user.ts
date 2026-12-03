// What a run keeps of the person's own Claude Code settings: how it signs
// in, its environment and its plugins, and no permissions, sandbox or hooks
// (the 2026-12-03 review, C9). Runs used to load the
// person's ~/.claude/settings.json (`--setting-sources user`), and its
// permissions.allow, sandbox.excludedCommands and allowedDomains merged into
// every run's, widening the fence an app's run was given. Now a run loads no
// settings but Wake's, and from the person's file only how Claude Code
// reaches its model, the environment and the plugins they turned on.
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const CARRIED = ["apiKeyHelper", "awsAuthRefresh", "awsCredentialExport", "forceLoginMethod"];
/**
 * The person's environment rides along (a proxy, NODE_EXTRA_CA_CERTS, the
 * provider; the PR 68 review), but none of what loosens or switches off a
 * fence, nor what loads code into the tools the run starts.
 */
const KEPT_OUT_ENV =
  /SANDBOX|PERMISSION|BYPASS|DANGEROUS|SKIP|DISABLE|^(NODE_OPTIONS|BUN_OPTIONS|LD_|DYLD_|GIT_|GH_)/i;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The sign-in settings of a settings object, and none of its permissions, sandbox or hooks. */
export function signInSettings(settings: unknown): Record<string, unknown> {
  if (!isRecord(settings)) return {};
  const out: Record<string, unknown> = {};
  for (const key of CARRIED) if (typeof settings[key] === "string") out[key] = settings[key];
  // The plugins they turned on: what each may do still asks, or is denied.
  if (isRecord(settings.enabledPlugins)) out.enabledPlugins = settings.enabledPlugins;
  if (isRecord(settings.env)) {
    const env = Object.fromEntries(
      Object.entries(settings.env).filter(
        ([key, value]) => !KEPT_OUT_ENV.test(key) && typeof value === "string",
      ),
    );
    if (Object.keys(env).length > 0) out.env = env;
  }
  return out;
}

/** The person's sign-in settings, from Claude Code's own folder. */
export async function readSignIn(home: string): Promise<Record<string, unknown>> {
  const folder = process.env.CLAUDE_CONFIG_DIR ?? join(home, ".claude");
  try {
    return signInSettings(JSON.parse(await readFile(join(folder, "settings.json"), "utf8")));
  } catch {
    return {};
  }
}
