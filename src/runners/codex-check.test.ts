// What a check's Codex may use (codex-check.ts), what it is told, and that
// its last words reach Wake, where the verdict is read.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ClaudeRun, rules, type Spawn } from "../claude";
import { codexArgs, codexPrompt, runCodex } from "./codex";
import { otherServers } from "./codex-check";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const base: ClaudeRun = {
  cwd: "/w/check-0123",
  sessionId: "11111111-2222-4333-8444-555555555555",
  prompt: "Check the fix.",
  mcpServer: "example",
  defaultBranch: "main",
  extraAllowedTools: [],
  timeoutMs: 60_000,
  tool: "codex",
  permissionMode: "acceptEdits",
};
const check: ClaudeRun = { ...base, check: { commit: SHA, others: ["github"] } };

let home = "";
let before: string | undefined;
beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "wake-codex-check-"));
  before = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
});
afterAll(async () => {
  if (before === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = before;
  await rm(home, { recursive: true, force: true });
});

describe("the servers a check may not use", () => {
  const app = { name: "example", domain: "app.example" };
  test("are all but the app's, by its name or at its address", async () => {
    expect(await otherServers(app)).toEqual([]);
    await writeFile(
      join(home, "config.toml"),
      [
        "[mcp_servers.example]",
        'url = "https://mcp.app.example/mcp"',
        "[mcp_servers.example-2]",
        'url = "https://mcp.app.example/mcp"',
        "[mcp_servers.github]",
        'url = "https://api.githubcopilot.com/mcp"',
        "[mcp_servers.lookalike]",
        'url = "https://app.example.evil.test/mcp"',
        "[mcp_servers.local]",
        'command = "node"',
      ].join("\n"),
    );
    expect(await otherServers(app)).toEqual(["github", "lookalike", "local"]);
  });
  test("a config Wake can't read, or a server it can't name, runs no check", async () => {
    await writeFile(join(home, "config.toml"), "[mcp_servers.x\nurl = 1");
    await expect(otherServers(app)).rejects.toThrow("couldn't read which MCP servers");
    await writeFile(join(home, "config.toml"), '[mcp_servers."a b"]\ncommand = "x"\n');
    await expect(otherServers(app)).rejects.toThrow("couldn't read which MCP servers");
  });
});

test("a check's Codex has them off, with its other ways out; an ordinary run's is as before", () => {
  const args = codexArgs(check);
  for (const setting of [
    "mcp_servers.github.enabled=false",
    "features.apps=false",
    "features.browser_use=false",
    "features.computer_use=false",
  ]) {
    expect(args[args.indexOf(setting) - 1]).toBe("-c");
  }
  expect(args).not.toContain("--approve-for-me");
  // A rule of the person's that allows `git push` runs it outside the sandbox.
  expect(args).toContain("--ignore-rules");
  expect(codexArgs(base)).not.toContain("--ignore-rules");
  expect(codexArgs(base).join(" ")).not.toMatch(/features\.|enabled=false/);
});

test("a check is told to answer for its commit, and nothing of an ordinary run's work", () => {
  const prompt = codexPrompt(check);
  expect(prompt).toContain(`VERDICT: yes ${SHA}:`);
  expect(prompt).toContain("git diff origin/main...HEAD");
  expect(prompt).not.toMatch(/wakectl push|open a pull request/i);
});

test("a fix is told where it starts, and when it is the last attempt", () => {
  const fix = (attempt: number): string =>
    rules({ ...base, tool: "claude", incident: { commit: SHA, attempt, most: 2 } });
  expect(fix(1)).toContain(`starts from ${SHA}`);
  expect(fix(1)).not.toContain("It is the last");
  expect(fix(2)).toContain("It is the last");
});

test("the last thing Codex said comes back with its result", async () => {
  const say = (text: string): string =>
    JSON.stringify({ type: "item.completed", item: { type: "agent_message", text } });
  const spawn: Spawn = async (_args, o) => {
    for (const line of [
      say("Looking."),
      say(`VERDICT: yes ${SHA}: ok`),
      JSON.stringify({ type: "turn.completed" }),
    ]) {
      o.onLine?.(line);
    }
    return { code: 0, stdout: "", stderr: "", timedOut: false };
  };
  expect(await runCodex(check, spawn)).toEqual({ ok: true, said: `VERDICT: yes ${SHA}: ok` });
});
