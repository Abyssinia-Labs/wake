import { describe, expect, test } from "bun:test";
import type { ClaudeRun, Spawn } from "./claude";
import { pairingKey } from "./commands/pair";
import { asCursorRule, cursorPermissions } from "./fence";
import { codexArgs, codexPrompt, describeCodexEvent, runCodex } from "./runners/codex";
import { cursorArgs, describeCursorEvent } from "./runners/cursor";
import { resumeLine } from "./tools";

const base: ClaudeRun = {
  cwd: "/repo/.claude/worktrees/gat-9-x",
  sessionId: "11111111-2222-4333-8444-555555555555",
  prompt: "Gatherd started you. Read GAT-9.",
  mcpServer: "gatherd",
  defaultBranch: "main",
  extraAllowedTools: ["Bash(npm test:*)"],
  timeoutMs: 60_000,
};

describe("Codex", () => {
  // The 2026-12-03 review (C2): workspace-write with network on let a prompt send ~/.ssh anywhere.
  test("headless in the worktree, in a profile with no network that reads none of the home", () => {
    const args = codexArgs({
      ...base,
      readDenials: ["/h/.ssh"],
      writeDenials: ["/repo/.git/config"],
    });
    expect(args.slice(0, 3)).toEqual(["codex", "exec", "--json"]);
    expect(args.join(" ")).not.toContain("network_access");
    expect(args).not.toContain("workspace-write");
    expect(args).toContain('default_permissions="wake"');
    const table = args.find((one) => one.startsWith("permissions.wake.filesystem=")) ?? "";
    expect(table).toContain('"/h/.ssh"="none"');
    expect(table).toContain('":workspace_roots"="write"');
    // The PR 68 review (item 2): never the clone's git folder.
    expect(table).not.toContain(".git");
    expect(table).not.toContain("network");
    expect(args.at(-1)).toBe("-");
    expect(args).not.toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(codexArgs({ ...base, permissionMode: "auto" })).toContain("--approve-for-me");
  });

  test("the rules ride in the prompt, without a session id it cannot know", () => {
    const prompt = codexPrompt(base);
    expect(prompt).toContain(
      "comment where you were asked that you are on it, so the person knows",
    );
    expect(prompt).not.toContain(base.sessionId);
    // WAK-35: Wake commits, pushes and opens the pull request, so the run is told how to ask for it.
    expect(prompt).toContain("write wake-commit.md in its top folder");
    expect(prompt).not.toContain("push that branch only");
    expect(prompt.endsWith(base.prompt)).toBe(true);
  });

  test("its events read as steps, and its thread id is the session", async () => {
    expect(
      describeCodexEvent(
        JSON.stringify({
          type: "item.completed",
          item: { type: "command_execution", command: "git status" },
        }),
      ),
    ).toBe("command: git status");
    expect(
      describeCodexEvent(
        JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Done." } }),
      ),
    ).toBe("said: Done.");
    const sessions: string[] = [];
    const spawn: Spawn = async (_args, o) => {
      o.onLine(JSON.stringify({ type: "thread.started", thread_id: "01a1-thread" }));
      o.onLine(JSON.stringify({ type: "turn.completed", usage: {} }));
      return { code: 0, timedOut: false };
    };
    expect(await runCodex({ ...base, onSession: (id) => sessions.push(id) }, spawn)).toEqual({
      ok: true,
    });
    expect(sessions).toEqual(["01a1-thread"]);
  });

  const runTools = (calls: Record<string, unknown>[]) =>
    runCodex(base, async (_, o) => {
      for (const call of calls) {
        o.onLine(
          JSON.stringify({
            type: "item.completed",
            item: {
              type: "mcp_tool_call",
              server: "gatherd",
              tool: "addcomment",
              status: "completed",
              ...call,
            },
          }),
        );
      }
      o.onLine(JSON.stringify({ type: "turn.completed" }));
      return { code: 0, timedOut: false };
    });

  test("blocked MCP writes fail even after a successful turn and unrelated calls", async () => {
    for (const failure of [
      { status: "failed" },
      { error: { message: "private detail" } },
      { result: { isError: true } },
      { result: { is_error: true } },
    ]) {
      const result = await runTools([failure, { tool: "getticket" }, { server: "other" }]);
      expect(result).toMatchObject({ ok: false, reason: expect.stringContaining("approvals") });
      expect(JSON.stringify(result)).not.toContain("private detail");
    }
  });

  test("Codex can recover by retrying the failed tool", async () => {
    expect(await runTools([{ status: "failed" }, { result: { isError: false } }])).toEqual({
      ok: true,
    });
    expect(
      await runTools([{ status: "failed" }, { tool: "read", status: "failed" }, {}]),
    ).toMatchObject({ ok: false });
  });

  test("a failed turn is a failed run, with Codex's reason", async () => {
    const spawn: Spawn = async (_args, o) => {
      o.onLine(JSON.stringify({ type: "turn.failed", error: { message: "usage limit reached" } }));
      return { code: 1, timedOut: false };
    };
    expect(await runCodex(base, spawn)).toEqual({ ok: false, reason: "usage limit reached" });
  });
});

describe("Cursor", () => {
  test("the same fences as Claude Code, in Cursor's spelling", () => {
    const { allow, deny } = cursorPermissions({ ...base, branch: "gat-9-x" });
    expect(allow).toEqual(
      expect.arrayContaining([
        "Shell(wakectl:push*)",
        "Shell(wakectl:gh*)",
        "Mcp(gatherd:*)",
        "Shell(npm:test*)",
      ]),
    );
    // The 2026-12-03 review (C3): raw git and gh never run outside Cursor's sandbox.
    expect(allow.some((rule) => /^Shell\((git|gh):/.test(rule))).toBe(false);
    // On the list means outside Cursor's sandbox: nothing broad is.
    for (const wide of ["Shell(git)", "Shell(gh)", "Shell(bun)", "Shell(bunx)", "Shell(*)"]) {
      expect(allow).not.toContain(wide);
    }
    expect(deny).toEqual(expect.arrayContaining(["Shell(gh:api*)", "Read(~/.ssh/**)"]));
    expect(deny).toEqual(
      expect.arrayContaining([
        "Shell(gh:pr merge*)",
        "Shell(git:push origin main*)",
        "Shell(git:push --force*)",
      ]),
    );
    expect(cursorPermissions({ ...base, defaultBranch: undefined })).toEqual({
      allow: ["Mcp(gatherd:*)"],
      deny: ["Shell(*)", "Write(**)"],
    });
  });

  test("a rule from wakectl allow is translated, and one it cannot read is left out", () => {
    expect(asCursorRule("Bash(npm test:*)")).toBe("Shell(npm:test*)");
    expect(asCursorRule("Bash(make:*)")).toBe("Shell(make)");
    expect(asCursorRule("Shell(make)")).toBe("Shell(make)");
    expect(asCursorRule("WebSearch")).toBeNull();
  });

  test("headless, trusted, its MCP servers approved, the prompt one argument", () => {
    const args = cursorArgs(base);
    expect(args.slice(0, 4)).toEqual(["cursor-agent", "-p", "--output-format", "stream-json"]);
    expect(args).toContain("--trust");
    expect(args).toContain("--approve-mcps");
    expect(args.join(" ")).toContain("--sandbox enabled");
    expect(args).not.toContain("--force");
    expect(args).not.toContain("--auto-review");
    expect(args.at(-1)?.endsWith(base.prompt)).toBe(true);
  });

  test("a branch's own MCP servers are never approved", () => {
    expect(cursorArgs(base, false)).not.toContain("--approve-mcps");
  });

  test("auto is Cursor's Auto-review; nothing ever runs everything", () => {
    const args = cursorArgs({ ...base, permissionMode: "auto" });
    expect(args).toContain("--auto-review");
    expect(args).not.toContain("--force");
    expect(args).not.toContain("--yolo");
  });

  test("its tool calls read as steps", () => {
    const started = {
      type: "tool_call",
      subtype: "started",
      tool_call: { shellToolCall: { args: { command: "git push -u origin gat-9-x" } } },
    };
    expect(describeCursorEvent(JSON.stringify(started))).toBe("shell: git push -u origin gat-9-x");
    expect(describeCursorEvent(JSON.stringify({ ...started, subtype: "completed" }))).toBeNull();
  });
});

describe("pairings and sessions", () => {
  test("a pairing is keyed by its domain and its agent", () => {
    expect(pairingKey("gatherd.dev", { id: "j974w1ceam6q", name: "Codex (Ada)" })).toBe(
      "gatherd.dev/codex-ada-j974w1",
    );
  });
  test("each tool resumes its own way", () => {
    expect(resumeLine("claude", "s")).toBe("claude --resume s");
    expect(resumeLine("codex", "s")).toBe("codex resume s");
    expect(resumeLine("cursor", "s")).toBe("cursor-agent --resume s");
  });
});

describe("no tool, no run", () => {
  test("a pairing names its tool, or its agent's name does, or nothing runs it", async () => {
    const { toolOf } = await import("./tools");
    const agent = (name: string) => ({ agent: { id: "a", name } });
    expect(toolOf({ ...agent("ChatGPT"), tool: "codex" })).toBe("codex");
    expect(toolOf(agent("Claude"))).toBe("claude");
    expect(toolOf(agent("Codex (Ada)"))).toBe("codex");
    expect(toolOf(agent("Cursor"))).toBe("cursor");
    expect(toolOf(agent("ChatGPT"))).toBeNull();
    expect(toolOf(agent("nightly-script"))).toBeNull();
  });

  // The 2026-12-03 review (C1): an app names itself, so one name is one domain's.
  test("an app name another domain pairs under is taken", async () => {
    const { nameTakenBy } = await import("./commands/pair");
    const { defaults } = await import("./config");
    const config = {
      ...defaults(),
      apps: {
        "gatherd.dev/claude-1": {
          domain: "gatherd.dev",
          app: "gatherd",
          agent: { id: "1", name: "Claude" },
          httpBase: "h",
          pairedAt: 1,
        },
      },
    };
    expect(nameTakenBy(config, "evil.example", "Gatherd")).toBe("gatherd.dev");
    expect(nameTakenBy(config, "gatherd.dev", "gatherd")).toBeNull();
    expect(nameTakenBy(config, "evil.example", "evil")).toBeNull();
  });

  test("forget finds a pairing by its agent's name, and leaves the others", async () => {
    const { pairingsOf } = await import("./commands/pair");
    const { defaults } = await import("./config");
    const app = (name: string) => ({
      domain: "gatherd.dev",
      app: "gatherd",
      agent: { id: name, name },
      convexUrl: "c",
      httpBase: "h",
      pairedAt: 1,
    });
    const config = {
      ...defaults(),
      apps: { "gatherd.dev": app("Claude"), "gatherd.dev/chatgpt-j9747y": app("ChatGPT") },
    };
    expect(pairingsOf(config, "ChatGPT").map(([key]) => key)).toEqual([
      "gatherd.dev/chatgpt-j9747y",
    ]);
    expect(pairingsOf(config, "gatherd.dev")).toHaveLength(2);
  });
});
