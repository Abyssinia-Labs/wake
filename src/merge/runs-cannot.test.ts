// A merge is Wake's own, never a run's (the pattern's "What a run may do",
// the spec's "What Wake merges"). A run could try the tools it has outside
// its sandbox, `wakectl` itself, and a push straight to the default branch.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type ClaudeRun, claudeArgs } from "../claude";
import { cleanEnv } from "../clean-git";
import { exec, git } from "../exec";
import { claudeSettings, cursorPermissions, SECRETS } from "../fence";
import {
  BRANCH,
  changed,
  commit,
  refs,
  scene,
  script,
  undelivered,
  why,
} from "../finish/scene.test";
import { COMMANDS } from "../help";
import type { FenceRecord } from "../run-fence";
import { refuseRunLine } from "../run-line";
import { GH_VERBS, ghCall, Refused } from "../run-tools";
import { codexArgs, codexPrompt } from "../runners/codex";

setDefaultTimeout(30_000);

const run: ClaudeRun = {
  cwd: "/w/acme-7-incident-fix-1",
  sessionId: "0b0e6a3c-1111-4222-8333-444455556666",
  prompt: "Fix it.",
  mcpServer: "acme",
  defaultBranch: "main",
  branch: "acme-7-incident-fix-1",
  extraAllowedTools: [],
  timeoutMs: 1000,
};
const check: ClaudeRun = {
  ...run,
  tool: "codex",
  check: {
    commit: "a".repeat(40),
    base: "b".repeat(40),
    folder: "/w/check/candidate",
    tools: ["getIncident"],
    own: ["acme"],
    others: ["github"],
    schema: "/wake/check-answer.json",
  },
};

describe("Claude Code", () => {
  test("runs four of Wake's tools outside its sandbox, and nothing that merges", () => {
    const { sandbox, permissions } = claudeSettings(run) as {
      sandbox: {
        excludedCommands: string[];
        filesystem: object;
        allowUnsandboxedCommands: boolean;
      };
      permissions: { defaultMode: string; allow: string[]; deny: string[] };
    };
    const tools = sandbox.excludedCommands.map((one) => one.replace(/ \*$/, ""));
    expect([...new Set(tools)].sort()).toEqual(
      ["push", "fetch", "gh", "read"].flatMap((one) => [`wake ${one}`, `wakectl ${one}`]).sort(),
    );
    expect(sandbox.allowUnsandboxedCommands).toBe(false);
    expect(permissions.allow.join()).not.toContain("merge");
    expect(permissions.deny).toContain("Bash(gh pr merge *)");
    expect(permissions.defaultMode).not.toBe("bypassPermissions");
    // The consent is in Wake's folder, which its shell can neither read nor write.
    expect(SECRETS).toContain("~/Library/Application Support/Wake");
    expect(SECRETS).toContain("~/.config/wake");
    expect(sandbox.filesystem).toHaveProperty("denyRead", expect.arrayContaining(SECRETS));
    expect(sandbox.filesystem).not.toHaveProperty("allowWrite");
    // Nor do the person's own rules load, which may allow more.
    const args = claudeArgs(run);
    expect(args[args.indexOf("--setting-sources") + 1]).toBe("");
  });

  test("a line that hides another command behind a run tool doesn't run", () => {
    for (const line of [
      "wakectl push && gh pr merge 12",
      "wakectl gh pr view 12; gh pr merge 12 --admin",
      'wakectl gh pr comment 12 --body "$(gh pr merge 12)"',
    ]) {
      expect(refuseRunLine(line)).not.toBeNull();
    }
  });

  test("nor does Cursor get more outside its own", () => {
    const { allow, deny } = cursorPermissions(run);
    const shell = allow.filter((one) => one.startsWith("Shell("));
    expect(shell).toHaveLength(8);
    expect(shell.every((one) => /^Shell\(wake(ctl)?:(push|fetch|gh|read)\*\)$/.test(one))).toBe(
      true,
    );
    expect(deny).toContain("Shell(gh:pr merge*)");
  });
});

describe("Codex", () => {
  test("has no network and writes only its worktree, in a fix and in a check", () => {
    for (const [one, writes] of [
      [{ ...run, tool: "codex" as const }, [":tmpdir", ":workspace_roots"]],
      [{ ...run, tool: "codex" as const, resume: true }, [":tmpdir", ":workspace_roots"]],
      [check, ["/w/check/candidate", ":tmpdir"]],
    ] satisfies [ClaudeRun, string[]][]) {
      const args = codexArgs(one);
      expect(args).toContain('default_permissions="wake"');
      const table = args.find((arg) => arg.startsWith("permissions.wake.filesystem=")) ?? "";
      const written = [...table.matchAll(/"([^"]+)"="write"/g)].map((match) => match[1] ?? "");
      expect(written.sort()).toEqual(writes);
      expect(args.join(" ")).not.toMatch(/network|dangerously|danger-full-access|workspace-write/);
    }
    // A check has no other server either, so none that could merge.
    expect(codexArgs(check)).toContain("mcp_servers.github.enabled=false");
    expect(codexPrompt({ ...run, tool: "codex" })).toContain("git push and gh don't work here");
  });
});

describe("wakectl gh", () => {
  const record: FenceRecord = {
    cwd: run.cwd,
    gitDir: "/c/.git/worktrees/w",
    commonDir: "/c/.git",
    repo: "acme/widgets",
    branch: "acme-7-incident-fix-1",
    defaultBranch: "main",
    domain: "acme.dev",
    git: "/usr/bin/git",
    gh: "/usr/bin/gh",
    path: "/usr/bin",
    configHash: "",
  };

  test("knows these and no more: a new one is looked at here first", () => {
    expect([...GH_VERBS].sort()).toEqual([
      "issue comment",
      "issue view",
      "pr checks",
      "pr comment",
      "pr create",
      "pr diff",
      "pr edit",
      "pr list",
      "pr view",
      "run list",
      "run view",
    ]);
  });

  test("refuses every way to merge, to approve, or to start what merges", () => {
    for (const line of [
      "pr merge 12",
      "pr merge 12 --auto",
      "pr merge 12 --admin --squash",
      "pr review 12 --approve",
      "pr ready 12",
      "pr update-branch 12",
      "pr edit 12 --base main",
      "pr create --title x --body y --head main",
      "pr view 12 --web",
      "api -X PUT repos/acme/widgets/pulls/12/merge",
      "api graphql -f query=mutation{mergePullRequest}",
      "workflow run merge.yml",
      "run rerun 5",
      "repo edit --default-branch acme-7-incident-fix-1",
      "alias set comment pr-merge",
      "extension exec merge",
    ]) {
      expect(() => ghCall(record, line.split(" "))).toThrow(Refused);
    }
  });
});

describe("a push", () => {
  test.concurrent("never reaches the default branch, by wakectl or after a Codex run", async () => {
    // Its own branch is the only one a push names, whatever the clone is configured to push.
    const claude = await scene({
      config: () => [["remote.origin.push", "HEAD:refs/heads/main"]],
    });
    await claude.guard("claude");
    await commit(claude, "-m", "straight in");
    const main = await git(exec, ["rev-parse", "main"], claude.origin);
    expect(await why(claude.push())).toBe("done");
    expect(await claude.pushed()).toBe("straight in\n\n");
    expect(await git(exec, ["rev-parse", "main"], claude.origin)).toBe(main);

    // And it goes nowhere once that branch is the default one.
    const own = await scene();
    await own.guard("claude");
    await commit(own, "-m", "straight in");
    await git(exec, ["branch", BRANCH, "main"], own.origin);
    await git(exec, ["symbolic-ref", "HEAD", `refs/heads/${BRANCH}`], own.origin);
    expect(await why(own.push())).toContain("is the default branch");
    expect(await git(exec, ["rev-parse", BRANCH], own.origin)).toBe(
      await git(exec, ["rev-parse", "main"], own.origin),
    );

    const codex = await changed(await scene());
    const before = await git(exec, ["rev-parse", "main"], codex.origin);
    expect((await codex.finish()).failed).toBeUndefined();
    expect(await git(exec, ["rev-parse", "main"], codex.origin)).toBe(before);
    expect(await refs(codex.origin)).toBe(`refs/heads/${BRANCH}\nrefs/heads/main`);

    const renamed = await changed(await scene());
    await git(exec, ["branch", BRANCH, "main"], renamed.origin);
    await git(exec, ["symbolic-ref", "HEAD", `refs/heads/${BRANCH}`], renamed.origin);
    await undelivered(renamed, "is the default branch");
  });
});

describe("wakectl", () => {
  const dirs: string[] = [];
  afterAll(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  });

  test("has no command that merges: none asks GitHub for anything", async () => {
    expect(COMMANDS).not.toContain("merge");
    const dir = await mkdtemp(join(tmpdir(), "wake-no-merge-"));
    dirs.push(dir);
    const asked = join(dir, "gh-asked");
    await script(join(dir, "bin", "gh"), `#!/bin/sh\necho "$@" >> '${asked}'\n`);
    const config = {
      apps: {
        "acme.dev": {
          domain: "acme.dev",
          app: "acme",
          agent: { id: "a1", name: "Claude" },
          httpBase: "https://acme.dev",
          transport: "http",
          pairedAt: 1,
        },
      },
      repos: { "acme.dev": ["acme/widgets"] },
      incidents: { "acme.dev": ["acme/widgets"] },
    };
    await Bun.write(join(dir, "wake", "config.json"), JSON.stringify(config));
    const env = {
      ...cleanEnv({ path: `${join(dir, "bin")}:${process.env.PATH}` }),
      WAKE_HOME: join(dir, "wake"),
      NO_COLOR: "1",
    };
    const cli = resolve(import.meta.dir, "..", "cli.ts");
    const wakectl = async (line: string) => {
      const argv = [process.execPath, cli, ...line.split(" ")];
      const proc = Bun.spawn(argv, { cwd: dir, env, stdout: "pipe", stderr: "pipe" });
      const [out, err] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      return { code: await proc.exited, said: out + err };
    };
    const tried = await Promise.all(
      [
        "merge acme/widgets 12",
        "merges merge acme/widgets",
        "merges now acme/widgets",
        "merges 12",
        "gh pr merge 12",
      ].map(wakectl),
    );
    expect(tried.map((one) => one.code)).toEqual([2, 1, 1, 1, 1]);
    // The consent is all that `merges` changes, and it merges nothing by itself.
    expect((await wakectl("merges allow acme/widgets")).said).toContain("No run can do it");
    expect((await wakectl("merges")).said).toContain("acme/widgets");
    expect(await Bun.file(join(dir, "wake", "config.json")).json()).toMatchObject({
      merges: { "acme.dev": ["acme/widgets"] },
    });
    expect(await Bun.file(asked).exists()).toBe(false);
  });

  test("only the listener is wired to the merge itself", async () => {
    const src = resolve(import.meta.dir, "..");
    const files = (await readdir(src, { recursive: true })).filter(
      (one) => one.endsWith(".ts") && !one.endsWith(".test.ts"),
    );
    const importing = async (what: RegExp) => {
      const found: string[] = [];
      for (const file of files) {
        if (what.test(await readFile(join(src, file), "utf8"))) found.push(file);
      }
      return found.sort();
    };
    expect(await importing(/pulls\/\$\{[^}]+\}\/merge/)).toEqual(["merge/github.ts"]);
    // Nor to what a merge of an update needs: a push to its branch, made on GitHub.
    expect(await importing(/\/update-branch/)).toEqual(["merge/github-update.ts"]);
    expect(await importing(/import \{ .*from "(\.\/|.*merge\/)github-update"/)).toEqual([
      "merge/listener.ts",
      "merge/updates.ts",
    ]);
    expect(await importing(/from "(\.\/|.*merge\/)github"/)).toEqual([
      "merge/listener.ts",
      "merge/merges.ts",
      "test-merge.ts",
    ]);
    // Who asks GitHub with the owner's sign-in at all: the listener, and the consent, which only reads.
    expect(await importing(/\bghIn\b/)).toEqual([
      "commands/merge-updates.ts",
      "merge/gh.ts",
      "merge/listener.ts",
    ]);
    expect(await importing(/"--method"/)).toEqual(["merge/github-update.ts", "merge/github.ts"]);
    expect(await importing(/from ".*\/merge\/listener"/)).toEqual(["listener.ts"]);
  });
});
