// A branch is one repository's (branch-repository.ts). The first part plays
// the fifth and sixth PR 80 reviews' findings through runSummons as the listener
// calls it, with two repositories, A (acme/widgets) and B (acme/other): B
// may never get what was made for A.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimBranch } from "./branch-repository";
import { defaults, type Paths, paths } from "./config";
import type { AgentTool, Outcome } from "./contract";
import { reasonFor } from "./errors";
import { exec, git } from "./exec";
import { finishCodexRun } from "./finish/finish";
import { as, BRANCH, changed, commit, refs, type Scene, scene, why } from "./finish/scene.test";
import { runSummons } from "./run";
import { realGuard } from "./run-guard";

setDefaultTimeout(30_000);

const TOOLS = ["codex", "claude", "cursor"] as const;
const ref = `refs/heads/${BRANCH}`;
const KEY = `branch.${BRANCH}.wakeRepository`;
const [A, B] = ["acme/widgets", "acme/other"] as const;
const url = (repo: string): string => `git@github.com:${repo}.git`;

// Where Codex would make a worktree of its own: never the person's ~/.codex.
const codexHome = process.env.CODEX_HOME;
let ours = "";
beforeAll(async () => {
  ours = await mkdtemp(join(tmpdir(), "wake-codex-"));
  process.env.CODEX_HOME = ours;
});
afterAll(async () => {
  if (codexHome === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = codexHome;
  await rm(ours, { recursive: true, force: true });
});

const config = (s: Scene, ...args: string[]): Promise<string> =>
  git(exec, ["config", ...args], s.clone);
/** The branch as one no run has been on yet. */
const forget = async (s: Scene): Promise<void> => {
  await config(s, "--unset", KEY);
};
const point = async (s: Scene, repo: string): Promise<void> => {
  await config(s, "remote.origin.url", url(repo));
};

/** The scene with B there too, a fork: all A has, and nothing of the branch. */
async function forked(): Promise<Scene> {
  const s = await scene();
  await git(exec, ["clone", "--quiet", "--bare", s.origin, s.other]);
  const p = placesOf(s);
  await writeFile(p.made, JSON.stringify([s.cwd]));
  await writeFile(p.branches, JSON.stringify([`${s.clone}#${BRANCH}`]));
  return s;
}

function placesOf(s: Scene): Paths {
  const keys = Object.keys(paths());
  const all = Object.fromEntries(keys.map((key) => [key, join(s.wake, key)]));
  return { ...(all as unknown as Paths), home: s.wake };
}

/** A summons for the branch, as the listener runs it; `play` is what its agent does. */
function summon(
  s: Scene,
  tool: AgentTool,
  repo: string,
  play: () => Promise<unknown> = async () => {},
  branch: string = BRANCH,
): Promise<Outcome> {
  const p = placesOf(s);
  const target = { kind: "ticket", ref: "GAT-9", url: "https://example.com/t/9" };
  const agent = { id: "a1", name: tool, tool };
  return runSummons(
    { id: "s1", app: "example", kind: "assigned", target, repo, branch, at: 1 },
    { prompt: "Fix it." },
    { domain: "example.com", app: "example", agent, httpBase: "https://h", pairedAt: 1 },
    {
      config: { ...defaults(), roots: [s.dir], repos: { "example.com": [A, B] } },
      paths: p,
      deps: {
        exec,
        herdrUp: async () => false,
        newId: () => crypto.randomUUID(),
        guard: async (o) => {
          const guarded = await realGuard(p.fences, join(s.dir, "home"))(o);
          await s.record({ gh: join(s.dir, "gh") });
          return guarded;
        },
        finish: (cwd, o) => finishCodexRun(p.fences, cwd, o),
        claude: async () => {
          await play();
          return { ok: true };
        },
      },
      onStart: () => {},
    },
    // As the scheduler tells the app of a run that threw.
  ).catch((error) => ({ id: "s1", outcome: "failed", reason: reasonFor(error) }));
}

const DONE = { id: "s1", outcome: "done" } as const;
/** A run for B, which would publish all it finds: refused, and B has what it had. */
async function keptFromB(s: Scene, reason: string, branch = BRANCH): Promise<void> {
  const all = async (): Promise<void> => {
    await s.write("b.txt", "b\n");
    await s.say();
  };
  const outcome = await summon(s, "codex", B, all, branch);
  expect(await refs(s.other)).toBe("refs/heads/main");
  expect(outcome.outcome).toBe("failed");
  expect(outcome.reason).toContain(reason);
}
const BELONGS = `belongs to ${A}, and this clone is now for ${B}. Point origin back, or delete the branch.`;
const leave = (s: Scene) => (): Promise<unknown> => s.write("private.txt", "mine\n");

describe("what was made for one repository never reaches another", () => {
  test.concurrent("1: fetched from A and pushed to B, then both B", async () => {
    const s = await forked();
    await commit(s, "-m", "private");
    await git(exec, ["push", "-q", "origin", BRANCH], s.cwd);
    await forget(s);
    await config(s, "remote.origin.pushurl", url(B));
    // Not Codex, whose work could go nowhere (destination.test.ts).
    for (const _ of ["first", "again"]) expect(await summon(s, "claude", A)).toEqual(DONE);
    await point(s, B);
    await keptFromB(s, `belongs to ${A}, pushed to ${B}, and this clone is now for ${B}.`);
  });

  test.concurrent("2: a run for B waits for the one for A in the same worktree", async () => {
    const s = await forked();
    await forget(s);
    let second: Promise<Outcome> | undefined;
    let early: unknown;
    const began = Promise.withResolvers<void>();
    const written = Promise.withResolvers<void>();
    const first = await summon(s, "claude", A, async () => {
      await point(s, B);
      second = summon(s, "codex", B, async () => {
        began.resolve();
        await written.promise;
        await s.say();
      });
      // Were it not to wait, it would be at work, or refused, in a moment.
      early = await Promise.race([began.promise, second, Bun.sleep(2_000).then(() => "waits")]);
      await leave(s)();
      written.resolve();
      if (early !== "waits") await second;
    });
    const outcome = await second;
    expect(await refs(s.other)).toBe("refs/heads/main");
    expect(outcome?.reason).toContain(BELONGS);
    expect(first).toEqual(DONE);
    expect(early).toBe("waits");
  });

  test.concurrent("3: with the branch renamed, or the clone moved", async () => {
    const [renamed, moved] = await Promise.all([forked(), forked()]);
    for (const s of [renamed, moved]) expect(await summon(s, "claude", A, leave(s))).toEqual(DONE);
    await git(exec, ["branch", "-m", BRANCH, "gat-10-y"], renamed.clone);
    await point(renamed, B);
    await keptFromB(renamed, `gat-10-y ${BELONGS}`, "gat-10-y");

    await point(moved, B);
    const to = join(moved.dir, "moved");
    await rename(moved.clone, to);
    await git(exec, ["worktree", "repair", moved.cwd], to);
    await keptFromB(moved, BELONGS);
  });

  test.concurrent("4: with git told not to show new files", async () => {
    const s = await forked();
    await config(s, "status.showUntrackedFiles", "no");
    expect(await summon(s, "claude", A, leave(s))).toEqual(DONE);
    await point(s, B);
    await keptFromB(s, BELONGS);
  });

  test.concurrent("5: with a record that isn't one, whatever the tool", async () => {
    const s = await forked();
    expect(await summon(s, "claude", A, () => commit(s, "-m", "private"))).toEqual(DONE);
    await point(s, B);
    for (const spoil of [
      ["--replace-all", KEY, ""],
      ["--add", KEY, B],
      [KEY, "x y", "^$"],
    ]) {
      await config(s, ...spoil);
      for (const tool of TOOLS) {
        const outcome = await summon(s, tool, B, () => s.push());
        expect(await refs(s.other)).toBe("refs/heads/main");
        expect(outcome.reason).toContain(`Wake can't read which repository ${BRANCH} belongs to`);
      }
    }
  });

  test.concurrent("6: a ref set by hand isn't GitHub's word", async () => {
    const s = await forked();
    await config(s, "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main");
    await commit(s, "-m", "private");
    const hand = `refs/remotes/origin/${BRANCH}`;
    const codex = async (): Promise<void> => {
      const outcome = await summon(s, "codex", A, () => changed(s));
      expect(await s.pushed()).toBe("");
      expect(outcome.reason).toContain("has commits GitHub lacked when the run began");
    };
    await git(exec, ["update-ref", hand, BRANCH], s.clone);
    expect(await summon(s, "claude", A)).toEqual(DONE);
    // Once it is gone, and while it is there.
    await git(exec, ["update-ref", "-d", hand], s.clone);
    await codex();
    await git(exec, ["update-ref", hand, BRANCH], s.clone);
    await codex();
  });

  test.concurrent("7: on a branch that lost its note, or never had one", async () => {
    const [renamed, fresh] = await Promise.all([forked(), forked()]);
    for (const s of [renamed, fresh]) expect(await summon(s, "claude", A, leave(s))).toEqual(DONE);
    // Another git has the settings just then: the branch gets its new name, the note doesn't.
    const lock = join(renamed.clone, ".git", "config.lock");
    await writeFile(lock, "");
    await exec(["git", "branch", "-m", BRANCH, "gat-10-y"], { cwd: renamed.clone });
    await rm(lock);
    await git(exec, ["switch", "-q", "-c", "gat-10-y"], fresh.cwd);
    for (const s of [renamed, fresh]) {
      await point(s, B);
      await keptFromB(s, "gat-10-y has uncommitted files", "gat-10-y");
    }
  });

  test.concurrent("8: with an origin of two addresses, one of them B's", async () => {
    const s = await forked();
    await git(exec, ["branch", "theirs", "main"], s.other);
    await config(s, "--replace-all", "remote.origin.url", url(B));
    await config(s, "--add", "remote.origin.url", url(A));
    await config(s, "remote.origin.pushurl", url(A));
    const refusal = "origin has more than one address";
    const codex = await summon(s, "codex", A);
    // Before git fetched a thing.
    expect(await refs(s.clone)).not.toContain("theirs");
    expect(codex.reason).toContain(refusal);
    expect(await summon(s, "claude", A, () => commit(s, "-m", "private"))).toEqual(DONE);
    expect(await why(s.push())).toContain("leads somewhere other than acme/widgets");
    // Nor two to push to.
    await config(s, "--replace-all", "remote.origin.url", url(A));
    await config(s, "--add", "remote.origin.pushurl", url(B));
    expect((await summon(s, "codex", A)).reason).toContain(refusal);
    expect(await s.pushed()).toBe("");
  });
});

describe("the branch's repository", () => {
  test.concurrent("is one for good: clean, by any tool, until origin is back or the branch is gone", async () => {
    const s = await forked();
    for (const tool of TOOLS) {
      expect(await why(s.next(tool, B, "again"))).toContain(`${BRANCH} ${BELONGS}`);
    }
    for (const tool of TOOLS) expect(await why(s.next(tool))).toBe("done");
    await git(exec, ["worktree", "remove", s.cwd], s.clone);
    await git(exec, ["branch", "-D", BRANCH], s.clone);
    expect(await why(s.next("codex", B))).toBe("done");
    expect(await config(s, KEY)).toBe(B);
  });

  test.concurrent("is noted for a branch without one, which goes on as before", async () => {
    const s = await scene();
    await commit(s, "-m", "from before");
    await forget(s);
    for (const tool of TOOLS) expect(await why(s.next(tool))).toBe("done");
    expect(await config(s, KEY)).toBe(A);
  });

  test.concurrent("is noted beside other runs: one waits its turn, one under way isn't stopped", async () => {
    const s = await changed(await scene());
    const [commonDir, lock] = [join(s.clone, ".git"), join(s.clone, ".git", "config.lock")];
    const at = { commonDir, gitDir: commonDir, git: "git", path: process.env.PATH ?? "", repo: A };
    const others = Array.from({ length: 6 }, (_, i) => `gat-2${i}-x`);
    // Another git writes the clone's settings, and all of them find it at that.
    await writeFile(lock, "");
    const all = Promise.all(others.map((branch) => claimBranch({ ...at, branch }, "claude")));
    await Bun.sleep(1_000);
    await rm(lock);
    await all;
    for (const name of others) expect(await config(s, `branch.${name}.wakeRepository`)).toBe(A);
    expect((await s.finish()).failed).toBeUndefined();
  });
});

describe("a branch that was merged and deleted on GitHub", () => {
  for (const how of ["squash", "rebase"]) {
    test.concurrent(`by ${how} takes every tool again`, async () => {
      const s = await changed(await scene());
      expect((await s.finish()).failed).toBeUndefined();
      const id = await git(
        exec,
        [...as, "commit-tree", "-p", "main", "-m", `by ${how}`, `${ref}^{tree}`],
        s.origin,
      );
      await git(exec, ["update-ref", "refs/heads/main", id], s.origin);
      await git(exec, ["update-ref", "-d", ref], s.origin);
      for (const tool of TOOLS) expect(await why(s.next(tool))).toBe("done");
      // And Codex's next change is delivered, not taken for somebody's.
      await s.next("codex");
      await changed(s, "b.txt");
      expect((await s.finish()).failed).toBeUndefined();
      expect(await s.pushed()).toContain("Add a thing");
    });
  }
});

test.concurrent("a person's commit that quotes Codex's line is like any other", async () => {
  const s = await scene();
  await commit(s, "-m", "Quote it", "-m", "Co-authored-by: Codex <noreply@openai.com>");
  for (const tool of TOOLS) expect(await why(s.next(tool))).toBe("done");
  await s.push();
  expect(await s.pushed()).toContain("Quote it");
});
