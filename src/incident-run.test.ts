// A fix for an incident (WAK-31) on real git, with the agent faked: it starts
// from the version that broke, where its owner consented, and has two attempts.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ClaudeResult, type ClaudeRun, spawnClaude } from "./claude";
import { defaults } from "./config";
import { exec, git } from "./exec";
import { madeWorktrees } from "./made";
import {
  clone,
  commit,
  dir,
  fix,
  fixed,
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
    expect(seen?.timeoutMs).toBeWithin(44 * 60_000, 45 * 60_000 + 1);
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
    const outcome = await start(fix("inc-3", live), "claude", never, {
      config: { incidents: {} },
    });
    expect(outcome.reason).toContain("wakectl incidents allow");
    expect(await there(paths.attempts)).toBe(false);
    expect(await madeWorktrees(paths.made)).toEqual([]);
  });

  test("a commit that is missing, unknown, only here, or no commit at all is refused", async () => {
    // Made in the clone and never pushed, as the person's own unpushed work is.
    const tree = await git(exec, ["rev-parse", `${live}^{tree}`], clone);
    const local = await git(exec, [...who, "commit-tree", tree, "-m", "local", "-p", live], clone);
    expect((await start(fix("inc-4", undefined), "claude", never)).reason).toContain("whole id");
    // Nor does the clone saying that origin has it: Wake asks origin (the PR 81 review, point 5).
    await git(exec, ["update-ref", "refs/remotes/origin/forged", local], clone);
    await git(exec, ["update-ref", "refs/tags/v9", local], clone);
    await git(exec, ["update-ref", "refs/wake/origin/heads/forged", local], clone);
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

  // The second PR 81 review: both were taken for origin's.
  test("a ref Wake didn't just fetch, or a tag that looks like an id, is no commit of origin's", async () => {
    const tree = await git(exec, ["rev-parse", `${live}^{tree}`], clone);
    const local = await git(exec, [...who, "commit-tree", tree, "-m", "mine", "-p", live], clone);
    await git(exec, ["update-ref", "refs/wake/origin/extra/local", local], clone);
    const outcome = await start(fix("inc-4b", local), "claude", never);
    expect(outcome.reason).toContain("isn't on a branch of origin");
    const name = "c".repeat(64);
    await git(exec, ["update-ref", `refs/tags/${name}`, live], clone);
    const tagged = await start(fix("inc-4b", name), "claude", never);
    expect(tagged.reason).toContain("isn't on a branch of origin");
  });

  test("a ref that only names another doesn't count as origin's", async () => {
    const tree = await git(exec, ["rev-parse", `${live}^{tree}`], clone);
    const local = await git(exec, [...who, "commit-tree", tree, "-m", "own", "-p", live], clone);
    await git(exec, ["push", "-q", "origin", `${live}:refs/heads/side`], clone);
    await git(exec, ["update-ref", "refs/heads/mine", local], clone);
    // Origin has the branch, so the fetch neither prunes this nor writes over it.
    const ref = "refs/wake/origin/heads/side";
    await git(exec, ["symbolic-ref", ref, "refs/heads/mine"], clone);
    try {
      const outcome = await start(fix("inc-4c", local), "claude", never);
      expect(outcome.reason).toContain("isn't on a branch of origin");
      expect(await git(exec, ["symbolic-ref", ref], clone)).toBe("refs/heads/mine");
    } finally {
      await git(exec, ["symbolic-ref", "--delete", ref], clone);
    }
  });

  test("doesn't start where Wake can't list processes, and no attempt is counted", async () => {
    const path = process.env.PATH;
    process.env.PATH = join(dir, "no-programs");
    try {
      const outcome = await start(fix("inc-4d", live), "claude", never);
      expect(outcome.reason).toContain("list this machine's processes (ps)");
    } finally {
      process.env.PATH = path;
    }
    expect(await there(paths.attempts)).toBe(false);
  });

  test("an agent that couldn't start after all is no attempt", async () => {
    const path = process.env.PATH;
    const refused = async (run: ClaudeRun): Promise<ClaudeResult> => {
      // Processes could be listed at first, and can't by the time the agent is to start.
      process.env.PATH = join(dir, "no-programs");
      const how = { cwd: run.cwd, stdin: "", timeoutMs: 9_000, onLine: () => {} };
      try {
        await spawnClaude(["/bin/sh", "-c", "exit 0"], { ...how, leaveNothing: true });
        return { ok: true };
      } finally {
        process.env.PATH = path;
      }
    };
    for (let i = 0; i < 2; i += 1) {
      await expect(start(fix("inc-4e", live), "claude", refused)).rejects.toThrow("(ps)");
    }
    let attempt: number | undefined;
    const outcome = await start(fix("inc-4e", live), "claude", async (run) => {
      attempt = run.incident?.attempt;
      return { ok: true };
    });
    expect(outcome.outcome).toBe("done");
    expect(attempt).toBe(1);
  });

  test("runs none of the person's filters on it, and fetches no submodule", async () => {
    await git(exec, ["checkout", "-q", "--detach", live], clone);
    await commit(clone, ".gitattributes", "*.txt filter=evil\n");
    const odd = await commit(clone, "raw.txt", "as committed");
    await git(exec, ["push", "-q", "origin", `${odd}:refs/heads/odd`], clone);
    await git(exec, ["checkout", "-q", "main"], clone);
    const ran = join(dir, "filter-ran");
    const settings = [
      ["filter.evil.smudge", `touch ${ran}; sed s/committed/changed/`],
      ["filter.evil.clean", `touch ${ran}; cat`],
      ["filter.evil.required", "true"],
      ["submodule.recurse", "true"],
      ["fetch.recurseSubmodules", "true"],
    ] as const;
    for (const [key, value] of settings) await git(exec, ["config", key, value], clone);
    const fetched: string[][] = [];
    try {
      const outcome = await start(
        fix("inc-5f", odd),
        "claude",
        async (run) => {
          expect(await Bun.file(join(run.cwd, "raw.txt")).text()).toBe("as committed");
          return { ok: true };
        },
        {
          deps: {
            exec: async (cmd, options) => {
              if (cmd.includes("fetch")) fetched.push(cmd);
              return await exec(cmd, options);
            },
          },
        },
      );
      expect(outcome.outcome).toBe("done");
      expect(await there(ran)).toBe(false);
      expect(fetched).toHaveLength(1);
      expect(fetched[0]).toContain("--no-recurse-submodules");
    } finally {
      for (const [key] of settings) await git(exec, ["config", "--unset", key], clone);
    }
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

  // The PR 81 review, point 6.
  describe("a branch that is there already", () => {
    const refused = async (branch: string, why: string): Promise<void> => {
      const { reason } = await start(fix(branch, live), "claude", never);
      expect(reason).toContain(why);
      expect(reason).toContain("Name another branch");
    };
    const once = async (branch: string, agent: (cwd: string) => Promise<unknown>) => {
      const outcome = await start(fix(branch, live), "claude", async (run) => {
        await agent(run.cwd);
        return { ok: true };
      });
      expect(outcome.outcome).toBe("done");
    };

    test("on origin or here, and not this machine's own, is refused", async () => {
      await git(exec, ["push", "-q", "origin", `${newest}:refs/heads/inc-6`], clone);
      await refused("inc-6", "isn't as this machine left it");
      // Even one that is only the version that broke.
      await git(exec, ["branch", "inc-6b", live], clone);
      await refused("inc-6b", "isn't as this machine left it");
    });

    test("and moved since this machine's attempt is refused, here or on origin", async () => {
      // Its own text: made in the same second, it would be the very commit `fixed` is.
      await once("inc-6c", (cwd) => commit(cwd, "fix.txt", "another fix"));
      const tip = await git(exec, ["rev-parse", "inc-6c"], clone);
      await commit(join(clone, ".claude", "worktrees", "inc-6c"), "more.txt");
      await refused("inc-6c", "isn't as this machine left it");
      await git(exec, ["update-ref", "refs/heads/inc-6c", tip], clone);
      await git(exec, ["push", "-q", "origin", `${fixed}:refs/heads/inc-6c`], clone);
      await refused("inc-6c", "has other work on origin");
    });

    test("with changes nobody committed, shown or hidden, is refused", async () => {
      await once("inc-6d", (cwd) => writeFile(join(cwd, "left.txt"), "new"));
      await refused("inc-6d", "has changes nobody committed");
      await once("inc-6e", async (cwd) => {
        await git(exec, ["update-index", "--assume-unchanged", "live.txt"], cwd);
        await writeFile(join(cwd, "live.txt"), "hidden");
        expect(await git(exec, ["status", "--porcelain"], cwd)).toBe("");
      });
      await refused("inc-6e", "has changes nobody committed");
    });

    test("with the default branch's newer work merged into it is refused", async () => {
      await once("inc-6f", (cwd) => git(exec, ["reset", "-q", "--hard", newest], cwd));
      await refused("inc-6f", "with only the fix on top");
    });

    test("is another incident's when the app names another", async () => {
      await once("inc-6g", (cwd) => commit(cwd, "fix.txt"));
      const other = { ...fix("inc-6g", live), target: fix("inc-6h", live).target };
      expect((await start(other, "claude", never)).reason).toContain("Name another branch");
    });
  });

  test("starts from the commit itself, whatever refs/replace shows in its place", async () => {
    await git(exec, ["replace", live, newest], clone);
    try {
      await start(fix("inc-6r", live), "claude", async (run) => {
        expect(await there(join(run.cwd, "unreleased.txt"))).toBe(false);
        return { ok: true };
      });
    } finally {
      await git(exec, ["replace", "-d", live], clone);
    }
  });

  // The PR 81 review, point 8.
  test("consent taken back while it got ready starts no agent", async () => {
    const outcome = await start(fix("inc-8", live), "claude", never, {
      options: { readConfig: async () => defaults() },
    });
    expect(outcome.reason).toContain("hasn't approved");
  });

  // The PR 81 review, point 10: only the agent had a limit, counted from its own start.
  describe("its time", () => {
    const short = { config: { incidentTimeoutMinutes: 0.02 } };

    test("runs from the claim: getting ready comes out of the agent's", async () => {
      await start(
        fix("inc-10", live),
        "claude",
        async (run) => {
          expect(run.timeoutMs).toBeLessThan(45 * 60_000 - 300);
          return { ok: true };
        },
        { options: { report: () => Bun.sleep(300).then(() => true) } },
      );
    });

    test("spent on anything else, an app slow to answer too, starts no agent", async () => {
      const outcome = await start(fix("inc-10c", live), "claude", never, {
        config: { incidentTimeoutMinutes: 0.05 },
        options: { report: () => Bun.sleep(3_100).then(() => true) },
      });
      expect(outcome).toMatchObject({ outcome: "failed", reason: "Stopped after 0 minutes." });
    });

    test("bounds each command, and once it is over no agent starts", async () => {
      const limits: (number | undefined)[] = [];
      const outcome = await start(fix("inc-10b", live), "claude", never, {
        ...short,
        deps: {
          exec: async (cmd, options) => {
            limits.push(options?.timeoutMs);
            expect(options?.env?.GIT_NO_REPLACE_OBJECTS).toBe("1");
            if (!cmd.includes("fetch")) return await exec(cmd, options);
            // Its own command is what the time ends.
            await Bun.sleep(1_300);
            return await exec(cmd, { ...options, timeoutMs: 1 });
          },
        },
      });
      expect(outcome).toMatchObject({ outcome: "failed", reason: "Stopped after 0 minutes." });
      expect(limits.every((ms) => ms !== undefined && ms <= 60_000)).toBe(true);
    });
  });

  test("the default branch is never an incident's", async () => {
    const outcome = await start(fix("main", live), "claude", never);
    expect(outcome.reason).toContain("default branch");
  });
});
