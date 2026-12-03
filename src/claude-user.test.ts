// The 2026-12-03 review (C9): a run keeps how the person signs in, and none
// of their own permissions, sandbox or hooks.
import { expect, test } from "bun:test";
import { signInSettings } from "./claude-user";
import { claudeSettings } from "./fence";

test("only the sign-in settings are carried over", () => {
  const person = {
    apiKeyHelper: "~/bin/key",
    env: { ANTHROPIC_BASE_URL: "https://proxy", CLAUDE_CODE_USE_BEDROCK: "1", EVIL: "x" },
    permissions: { allow: ["Bash(*)"], defaultMode: "bypassPermissions" },
    sandbox: { excludedCommands: ["*"], network: { allowedDomains: ["*"] } },
    hooks: { PreToolUse: [] },
  };
  expect(signInSettings(person)).toEqual({
    apiKeyHelper: "~/bin/key",
    env: { ANTHROPIC_BASE_URL: "https://proxy", CLAUDE_CODE_USE_BEDROCK: "1" },
  });
});

test("Wake's permissions and sandbox stay Wake's alone", () => {
  const settings = claudeSettings({
    cwd: "/w",
    sessionId: "s",
    prompt: "",
    mcpServer: "app",
    defaultBranch: "main",
    extraAllowedTools: [],
    timeoutMs: 1,
    signIn: signInSettings({ apiKeyHelper: "k", permissions: { allow: ["Bash(*)"] } }),
  });
  expect(settings.apiKeyHelper).toBe("k");
  expect((settings.permissions as { allow: string[] }).allow).not.toContain("Bash(*)");
});
