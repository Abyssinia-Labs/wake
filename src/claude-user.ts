// What a run keeps of the person's own Claude Code settings: how it signs in,
// and nothing else (the 2026-12-03 review, C9). Runs used to load the
// person's ~/.claude/settings.json (`--setting-sources user`), and its
// permissions.allow, sandbox.excludedCommands and allowedDomains merged into
// every run's, widening the fence an app's run was given. Now a run loads no
// settings but Wake's, and these few keys, which say how Claude Code reaches
// its model, are carried over from the person's file.
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const CARRIED = ["apiKeyHelper", "awsAuthRefresh", "awsCredentialExport", "forceLoginMethod"];
/** The environment that says which provider and account: never one that loosens a fence. */
const CARRIED_ENV =
  /^(ANTHROPIC_|AWS_|CLAUDE_CODE_USE_|CLOUD_ML_REGION$|VERTEX_REGION_|GOOGLE_CLOUD_PROJECT$)/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The sign-in settings of a settings object, and none of its permissions, sandbox or hooks. */
export function signInSettings(settings: unknown): Record<string, unknown> {
  if (!isRecord(settings)) return {};
  const out: Record<string, unknown> = {};
  for (const key of CARRIED) if (typeof settings[key] === "string") out[key] = settings[key];
  if (isRecord(settings.env)) {
    const env = Object.fromEntries(
      Object.entries(settings.env).filter(
        ([key, value]) => CARRIED_ENV.test(key) && typeof value === "string",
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
