// A run's `wakectl` is the listener's own. In the first real run
// (2026-12-03) the listener ran main while ~/.bun/bin/wakectl was 0.5.0,
// which has no `push`, and the agent's `wakectl push` reached that one.
import { afterAll, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ClaudeRun, runClaude, type Spawn } from "./claude";
import type { PairedApp } from "./config";
import { claudeSettings } from "./fence";
import { firstOnPath, writeLaunchers } from "./launchers";
import { realGuard } from "./run-guard";
import { runCodex } from "./runners/codex";

const dir = await mkdtemp(join(tmpdir(), "wake-launchers-"));
afterAll(() => rm(dir, { recursive: true, force: true }));

/** A shell line, run on `path` as an agent's shell would run it. */
function sh(line: string, path: string): string {
  const done = Bun.spawnSync(["/bin/sh", "-c", line], { env: { PATH: path } });
  return done.stdout.toString().trim();
}

/** An older wakectl, as `bun add -g` left it, earlier on the PATH than this one. */
async function olderWakectl(): Promise<string> {
  const old = join(dir, "bun-bin");
  await mkdir(old, { recursive: true });
  await writeFile(join(old, "wakectl"), '#!/bin/sh\necho "0.5.0 has no $1"\n');
  await chmod(join(old, "wakectl"), 0o755);
  return `${old}:/usr/bin:/bin`;
}

// The listener, as a program that says it was reached (with a quote, so the launcher quotes).
const self = { command: "/bin/echo", args: ["the listener's"] };

test("the run's wakectl and wake are the listener's, not an older one on the PATH", async () => {
  const path = await olderWakectl();
  // The bug: what the agent's shell found.
  expect(sh("wakectl push", path)).toBe("0.5.0 has no push");
  const bin = await writeLaunchers(join(dir, "bin"), self);
  expect(sh("wakectl push", firstOnPath(bin, path))).toBe("the listener's push");
  expect(sh("wake gh pr view 3", firstOnPath(bin, path))).toBe("the listener's gh pr view 3");
});

test("the launchers follow the listener when it changes, and the folder leads the PATH once", async () => {
  const bin = await writeLaunchers(join(dir, "moving"), self);
  await writeLaunchers(bin, { command: "/bin/echo", args: ["0.7.1"] });
  expect(await readFile(join(bin, "wakectl"), "utf8")).toContain("'0.7.1'");
  expect(firstOnPath(bin, `/usr/bin:${bin}:/bin`)).toBe(`${bin}:/usr/bin:/bin`);
  expect(firstOnPath(bin, undefined)).toBe(bin);
});

const app: PairedApp = {
  domain: "example.com",
  app: "example",
  agent: { id: "a1", name: "Claude" },
  httpBase: "https://example.com",
  pairedAt: 1,
};

test("the guard writes the launchers beside the fence records, where no run writes", async () => {
  const room = join(dir, "room");
  await mkdir(room, { recursive: true });
  const fences = join(dir, "wake", "fences");
  const guarded = await realGuard(
    fences,
    join(dir, "home"),
    self,
  )({ tool: "claude", app, cwd: room });
  expect(guarded.bin).toBe(join(dir, "wake", "bin"));
  expect(sh("wakectl read x", firstOnPath(join(dir, "wake", "bin"), "/usr/bin:/bin"))).toBe(
    "the listener's read x",
  );
});

const run: ClaudeRun = {
  cwd: dir,
  sessionId: "0b0e6a3c-1111-4222-8333-444455556666",
  prompt: "x",
  mcpServer: "example",
  defaultBranch: "main",
  branch: "gat-70-x",
  extraAllowedTools: [],
  timeoutMs: 1000,
  bin: "/wake/bin",
};

test("Claude Code's settings lead its shell's PATH with them, in herdr too", () => {
  const plain = claudeSettings(run) as { env: Record<string, string> };
  expect(plain.env.PATH?.split(":")[0]).toBe("/wake/bin");
  // The person's own env and PATH stay, after Wake's folder.
  const theirs = claudeSettings({
    ...run,
    signIn: { env: { PATH: "/opt/x:/usr/bin", ANTHROPIC_BASE_URL: "https://proxy" } },
  }) as { env: Record<string, string> };
  expect(theirs.env).toEqual({
    PATH: "/wake/bin:/opt/x:/usr/bin",
    ANTHROPIC_BASE_URL: "https://proxy",
  });
});

test("a headless tool starts with the launchers first on its PATH", async () => {
  const paths: (string | undefined)[] = [];
  const spawn: Spawn = async (_args, o) => {
    paths.push(o.env?.PATH);
    return { code: 1, timedOut: false };
  };
  await runClaude(run, spawn);
  await runCodex({ ...run, tool: "codex" }, spawn);
  for (const path of paths) expect(path?.split(":")[0]).toBe("/wake/bin");
  expect(paths).toHaveLength(2);
});
