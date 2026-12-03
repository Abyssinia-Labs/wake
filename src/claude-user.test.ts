// The 2026-12-03 review (C9): a run keeps how the person signs in, and none
// of their own permissions, sandbox or hooks.
import { expect, test } from "bun:test";
import { signInSettings } from "./claude-user";
import { claudeSettings } from "./fence";

test("how it signs in, its environment and plugins are carried over, its fences aren't", () => {
  const person = {
    apiKeyHelper: "~/bin/key",
    env: {
      ANTHROPIC_BASE_URL: "https://proxy",
      CLAUDE_CODE_USE_BEDROCK: "1",
      NODE_EXTRA_CA_CERTS: "/etc/ca.pem",
      HTTPS_PROXY: "http://proxy:8080",
      CLAUDE_CODE_DISABLE_SANDBOX: "1",
      NODE_OPTIONS: "--require /tmp/x.js",
    },
    enabledPlugins: { "tool@market": true },
    permissions: { allow: ["Bash(*)"], defaultMode: "bypassPermissions" },
    sandbox: { excludedCommands: ["*"], network: { allowedDomains: ["*"] } },
    hooks: { PreToolUse: [] },
  };
  // The PR 68 review: the person's proxy, certificates and plugins ride along.
  expect(signInSettings(person)).toEqual({
    apiKeyHelper: "~/bin/key",
    enabledPlugins: { "tool@market": true },
    env: {
      ANTHROPIC_BASE_URL: "https://proxy",
      CLAUDE_CODE_USE_BEDROCK: "1",
      NODE_EXTRA_CA_CERTS: "/etc/ca.pem",
      HTTPS_PROXY: "http://proxy:8080",
    },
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
