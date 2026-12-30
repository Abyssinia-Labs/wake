// What a branch's earlier runs left, and which runs may go on from it
// (branch-work.ts), each next run started as run.ts starts it. A Codex
// commit whose push failed is in destination.test.ts too.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmod, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { exec, git } from "./exec";
import {
  as,
  BRANCH,
  changed,
  commit,
  refs,
  type Scene,
  scene,
  script,
  undelivered,
  why,
} from "./finish/scene.test";

setDefaultTimeout(30_000);

const TOOLS = ["codex", "claude", "cursor"] as const;
const ref = `refs/heads/${BRANCH}`;

/** The scene with `acme/other` there too, a fork: all the first one has, and nothing of the branch. */
async function forked(): Promise<Scene> {
  const s = await scene();
  await git(exec, ["clone", "--quiet", "--bare", s.origin, s.other]);
  return s;
}

describe("the clone's origin is another repository by the next run", () => {
  test.concurrent("a file a failed Codex run left isn't committed there", async () => {
    const s = await forked();
    await s.write("private.txt", "mine\n");
    await s.finish(false);
    for (const tool of TOOLS) {
      const said = await why(s.next(tool, "acme/other"));
      expect(said).toContain("unfinished work for acme/widgets");
      expect(said).toContain("now pushes to acme/other");
    }
    // Back where it was, the work goes on; removed, the branch may move.
    expect(await why(s.next("codex"))).toBe("done");
    await rm(join(s.cwd, "private.txt"));
    expect(await why(s.next("codex", "acme/other"))).toBe("done");
    expect(await why(s.next("codex", "acme/other"))).toBe("done");
  });

  test.concurrent("nor a commit, though its worktree was made again elsewhere", async () => {
    const s = await forked();
    await s.next("claude");
    await commit(s, "-m", "half done");
    // In the same repository it is the follow-up's.
    expect(await why(s.next("cursor"))).toBe("done");
    await git(exec, ["worktree", "remove", s.cwd], s.clone);
    for (const tool of TOOLS) {
      expect(await why(s.next(tool, "acme/other", "again"))).toContain("unfinished work");
    }
    expect(await refs(s.other)).toBe("refs/heads/main");
    expect(await why(s.next("cursor", "acme/widgets", "again"))).toBe("done");
  });

  test.concurrent("nor one the clone still has as pushed, for want of fetching every branch", async () => {
    const s = await forked();
    await git(
      exec,
      ["config", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main"],
      s.clone,
    );
    await s.next("claude");
    await commit(s, "-m", "pushed there");
    await s.push();
    expect(await why(s.next("claude", "acme/other"))).toContain("unfinished work");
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

describe("a commit Wake couldn't push", () => {
  const FAILS = "#!/bin/sh\nexit 255\n";
  test.concurrent("frees the branch once a person pushes it, or takes it off", async () => {
    for (const how of ["push", "reset"]) {
      const s = await changed(await scene());
      const ssh = join(s.dir, "ssh");
      const works = await Bun.file(ssh).text();
      await script(ssh, FAILS);
      await undelivered(s, "git or GitHub failed");
      await script(ssh, works);
      expect(await why(s.next("claude"))).toContain("that Wake couldn't push");
      const args = how === "push" ? ["push", "-q", "origin", BRANCH] : ["reset", "-q", "HEAD~1"];
      await git(exec, args, s.cwd);
      expect(await why(s.next("claude"))).toBe("done");
    }
  });

  test.concurrent("isn't hidden by a replacement", async () => {
    const s = await changed(await scene());
    await script(join(s.dir, "ssh"), FAILS);
    await undelivered(s, "git or GitHub failed");
    // Seen through it, a commit on top has only main below.
    await commit(s, "-m", "on top");
    await git(exec, ["replace", "--graft", BRANCH, "main"], s.clone);
    expect(await why(s.guard("claude"))).toContain("that Wake couldn't push");
  });
});

describe("the record itself", () => {
  test.concurrent("a branch without one goes on as before, and has one then", async () => {
    const s = await scene();
    const work = join(s.wake, "work");
    await commit(s, "-m", "from before");
    await rm(work, { recursive: true });
    for (const tool of TOOLS) expect(await why(s.next(tool))).toBe("done");
    expect(await readdir(work)).toHaveLength(1);
  });

  test.concurrent("one Wake can't read or write stops Codex's commit alone", async () => {
    const s = await scene();
    const work = join(s.wake, "work");
    const [name] = await readdir(work);
    const file = join(work, name ?? "");
    const good = await Bun.file(file).text();
    await writeFile(file, "{");
    for (const tool of TOOLS) expect(await why(s.next(tool))).toBe("done");
    await changed(s);
    const cant = "Wake can't read or write its record of which repository the branch is for";
    expect((await s.finish()).failed).toContain(cant);
    // One that says otherwise, as when it couldn't be updated at the start.
    await writeFile(file, '{"repository":"acme/other"}');
    expect((await s.finish()).failed).toContain(cant);
    await writeFile(file, good);
    await chmod(work, 0o500);
    expect((await s.finish()).failed).toContain(cant);
    await commit(s, "-m", "by Claude Code");
    await s.push();
    expect(await s.pushed()).toContain("by Claude Code");
    await chmod(work, 0o700);
    expect((await s.finish()).failed).toBeUndefined();
  });
});
