// A fix for an incident (WAK-31) on real git, with the agent faked: it starts
// from the version that broke, where its owner consented, and has two attempts.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { ClaudeResult, ClaudeRun } from "./claude";
import { exec, git } from "./exec";
import { madeWorktrees } from "./made";
import {
  clone,
  commit,
  dir,
  fix,
  live,
  never,
  newest,
  newHome,
  origin,
  paths,
  setUp,
  start,
  tearDown,
  there,
  who,
} from "./test-incident";

beforeAll(setUp);
afterAll(tearDown);
beforeEach(newHome);

describe("a fix", () => {
  test("starts from the version that broke, not from the default branch", async () => {
    let seen: ClaudeRun | undefined;
    const outcome = await start(fix("inc-1", live), "claude", async (run) => {
      seen = run;
      expect(await git(exec, ["rev-parse", "HEAD"], run.cwd)).toBe(live);
      expect(await there(join(run.cwd, "unreleased.txt"))).toBe(false);
      return { ok: true };
    });
    expect(outcome).toEqual({ id: "fix-inc-1", outcome: "done" });
    expect(seen?.incident).toEqual({ commit: live, attempt: 1, most: 2 });
    expect(seen?.timeoutMs).toBe(45 * 60_000);
  });

  test("the second attempt carries on; a third is refused, by a restarted Wake too", async () => {
    const attempts: unknown[] = [];
    const agent = async (run: ClaudeRun): Promise<ClaudeResult> => {
      attempts.push(run.incident?.attempt);
      if (attempts.length === 1) await commit(run.cwd, "fix.txt");
      return { ok: false, reason: "Out of turns." };
    };
    for (let i = 0; i < 2; i += 1) {
      expect((await start(fix("inc-2", live), "claude", agent)).reason).toBe("Out of turns.");
    }
    const third = await start(fix("inc-2", live), "claude", never);
    expect(third).toMatchObject({ outcome: "failed" });
    expect(third.reason).toContain("has had its 2 attempts");
    // A new branch doesn't make it another incident.
    const renamed = { ...fix("inc-2-again", live), target: fix("inc-2", live).target };
    expect((await start(renamed, "claude", never)).reason).toContain("has had its 2 attempts");
    expect(attempts).toEqual([1, 2]);
  });

  test("is refused without consent, and nothing is made or counted", async () => {
    const outcome = await start(fix("inc-3", live), "claude", never, { incidents: {} });
    expect(outcome.reason).toContain("wakectl incidents allow");
    expect(await there(paths.attempts)).toBe(false);
    expect(await madeWorktrees(paths.made)).toEqual([]);
  });

  test("a commit that is missing, unknown, only here, or no commit at all is refused", async () => {
    // Made in the clone and never pushed, as the person's own unpushed work is.
    const tree = await git(exec, ["rev-parse", `${live}^{tree}`], clone);
    const local = await git(exec, [...who, "commit-tree", tree, "-m", "local", "-p", live], clone);
    expect((await start(fix("inc-4", undefined), "claude", never)).reason).toContain("whole id");
    for (const sha of ["d".repeat(40), local, tree]) {
      expect((await start(fix("inc-4", sha), "claude", never)).reason).toContain(
        "isn't on a branch of origin",
      );
    }
    for (const sha of [live.slice(0, 12), "main", "--upload-pack=x", live.toUpperCase()]) {
      const outcome = await start(fix("inc-4", sha), "claude", never);
      expect(outcome.outcome).toBe("failed");
      expect(outcome.reason).toContain("whole id");
    }
    expect(await there(paths.attempts)).toBe(false);
  });

  test("a release whose branch is gone is found by its tag", async () => {
    const other = join(dir, "other");
    await git(exec, ["clone", "-q", origin, other]);
    await git(exec, ["checkout", "-q", "--detach", live], other);
    const released = await commit(other, "hotfix.txt");
    await git(exec, [...who, "tag", "-a", "v1.0.1", "-m", "v1.0.1"], other);
    await git(exec, ["push", "-q", "origin", "v1.0.1"], other);
    const outcome = await start(fix("inc-5", released), "claude", async (run) => {
      expect(await git(exec, ["rev-parse", "HEAD"], run.cwd)).toBe(released);
      return { ok: true };
    });
    expect(outcome.outcome).toBe("done");
  });

  test("a branch that already holds the default branch's work is refused", async () => {
    await git(exec, ["push", "-q", "origin", `${newest}:refs/heads/inc-6`], clone);
    const outcome = await start(fix("inc-6", live), "claude", never);
    expect(outcome.reason).toContain("isn't");
    expect(outcome.reason).toContain("Name another branch");
  });

  test("the default branch is never an incident's", async () => {
    const outcome = await start(fix("main", live), "claude", never);
    expect(outcome.reason).toContain("default branch");
  });
});
