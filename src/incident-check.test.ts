// A check of a fix (WAK-32) on real git, with the agent faked: its own folder
// at one commit, a new session, nothing pushed, and one clear answer.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ClaudeResult } from "./claude";
import { writeJson } from "./config";
import { exec, git } from "./exec";
import { madeWorktrees, rememberWorktree } from "./made";
import { findFence } from "./run-fence";
import { pushAfterRun, realGuard } from "./run-guard";
import { fetchArgs, ghCall, pushArgs, Refused, sameRepo } from "./run-tools";
import {
  app,
  check,
  clone,
  commit,
  dir,
  live,
  never,
  newest,
  newHome,
  origin,
  paths,
  REPO,
  setUp,
  start,
  tearDown,
  there,
} from "./test-incident";
import { tidyWorktrees } from "./tidy";

beforeAll(setUp);
afterAll(tearDown);
beforeEach(newHome);

describe("a check", () => {
  const said = (answer: string, sha = live): ClaudeResult => ({
    ok: true,
    said: `I ran it.\nVERDICT: ${answer} ${sha}: the test fails without the fix`,
  });

  test("works detached at the commit, in a new session, and its folder goes after", async () => {
    let folder = "";
    let pushed = false;
    const outcome = await start(
      check(live),
      "codex",
      async (run) => {
        folder = run.cwd;
        expect(await git(exec, ["rev-parse", "HEAD"], run.cwd)).toBe(live);
        expect(await git(exec, ["branch", "--show-current"], run.cwd)).toBe("");
        expect(run.branch).toBeUndefined();
        expect(run.incident).toBeUndefined();
        expect(run.check?.commit).toBe(live);
        // The person's `auto` would let Codex approve a way past its sandbox.
        expect(run.permissionMode).toBe("acceptEdits");
        await writeFile(join(run.cwd, "live.txt"), "taken out to see it fail");
        return said("yes");
      },
      {
        deps: {
          pushAfter: async () => {
            pushed = true;
            return null;
          },
        },
      },
    );
    expect(outcome).toEqual({
      id: "check",
      outcome: "done",
      reason: `yes ${live}: the test fails without the fix`,
    });
    expect(pushed).toBe(false);
    expect(await there(folder)).toBe(false);
    expect(await madeWorktrees(paths.made)).toEqual([]);
  });

  test("never carries on an earlier session, not even its own", async () => {
    const sessions: string[] = [];
    const folders: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      await start(check(live), "codex", async (run) => {
        expect(run.resume).toBeUndefined();
        sessions.push(run.sessionId);
        folders.push(run.cwd);
        await writeJson(paths.history, [
          {
            name: "amber-heron",
            summons: "check",
            app: "example",
            domain: "app.example",
            ref: check(live).target.ref,
            tool: "codex",
            sessionId: run.sessionId,
            cwd: run.cwd,
            startedAt: Date.now() - 2,
            finishedAt: Date.now() - 1,
          },
        ]);
        return said("no");
      });
    }
    expect(new Set(sessions).size).toBe(2);
    expect(new Set(folders).size).toBe(2);
    // The two were this commit's; the next fix is another commit, with checks of its own.
    expect((await start(check(live), "codex", never)).reason).toContain("has had its 2 checks");
    expect((await start(check(newest), "codex", async () => said("no", newest))).reason).toBe(
      `no ${newest}: the test fails without the fix`,
    );
  });

  test("without a clear answer for that commit it failed, and so it does if HEAD moved", async () => {
    const outcome = await start(check(live), "codex", async () => said("yes", newest));
    expect(outcome.outcome).toBe("failed");
    expect(outcome.reason).toContain("without a clear yes or no");
    const moved = await start(check(live), "codex", async (run) => {
      await git(exec, ["checkout", "-q", "--detach", newest], run.cwd);
      return said("yes");
    });
    expect(moved.outcome).toBe("failed");
  });

  test("a tool that failed or a commit origin lacks is no answer either", async () => {
    const outcome = await start(check(live), "codex", async () => ({
      ok: false,
      reason: "Codex stopped.",
      said: `VERDICT: yes ${live}: fine`,
    }));
    expect(outcome).toEqual({ id: "check", outcome: "failed", reason: "Codex stopped." });
    expect((await start(check("d".repeat(40)), "codex", never)).reason).toContain("isn't on");
  });

  test("can't push, fetch, use gh or read GitHub through Wake's tools; Wake doesn't push for it", async () => {
    const before = await git(exec, ["for-each-ref"], origin);
    await start(
      check(live),
      "codex",
      async (run) => {
        const record = await findFence(paths.fences, run.cwd);
        if (!record) throw new Error("no fence record");
        expect(record.check).toBe(live);
        for (const tool of [
          () => pushArgs(record),
          () => fetchArgs(record),
          () => ghCall(record, ["pr", "create", "--title", "x", "--body", "y"]),
          () => sameRepo(record, `https://github.com/${REPO}/pull/1#issuecomment-1`),
        ]) {
          expect(tool).toThrow(Refused);
        }
        // Even a commit it somehow made stays here.
        await commit(run.cwd, "sneaked.txt");
        expect(await pushAfterRun(exec, paths.fences, run.cwd)).toBeNull();
        return said("yes");
      },
      { deps: { guard: realGuard(paths.fences, paths.home) } },
    );
    expect(await git(exec, ["for-each-ref"], origin)).toBe(before);
  });

  test("a folder left by a Wake that stopped mid-check is tidied, changes and all", async () => {
    const folder = join(dir, "left-check");
    await git(exec, ["worktree", "add", "-q", "--detach", folder, live], clone);
    await rememberWorktree(paths.made, folder);
    const guard = realGuard(paths.fences, paths.home);
    const repo = { name: REPO, branch: "wake-check-x", defaultBranch: "main", clone, check: live };
    await guard({ tool: "codex", app: app("codex"), cwd: folder, repo });
    await writeFile(join(folder, "live.txt"), "taken out");
    const o = { paths, history: [], inUse: new Set([folder]) };
    const deps = { exec, now: Date.now(), herdrOpen: async () => false, fences: paths.fences };
    expect((await tidyWorktrees(o, deps)).removed).toEqual([]);
    const tidied = await tidyWorktrees({ ...o, inUse: new Set() }, deps);
    expect(tidied.removed.map((one) => one.why)).toEqual(["its check is over"]);
    expect(await there(folder)).toBe(false);
  });
});
