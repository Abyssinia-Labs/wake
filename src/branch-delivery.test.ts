// The seventh PR 80 review: what a run between two others, or the settings of
// the clone's main checkout, could still let into another repository.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { exec, git } from "./exec";
import { BRANCH, changed, commit, type Scene } from "./finish/scene.test";
import {
  A,
  B,
  config,
  DONE,
  forked,
  keptFromB,
  leave,
  ownCodexHome,
  point,
  summon,
  url,
} from "./test-two-repos";

setDefaultTimeout(30_000);
ownCodexHome();

test.concurrent("another tool's run in between vouches for none of the files it found", async () => {
  const s = await forked();
  expect(await summon(s, "claude", A, leave(s))).toEqual(DONE);
  await git(exec, ["switch", "-q", "-c", "gat-10-y"], s.cwd);
  await point(s, B);
  const note = "branch.gat-10-y.wakeRepository";
  for (const tool of ["claude", "cursor"] as const) {
    // It runs as it always did.
    expect(await summon(s, tool, B, undefined, "gat-10-y")).toEqual(DONE);
    await keptFromB(s, "gat-10-y has uncommitted files", "gat-10-y");
    expect(await config(s, "--default", "none", "--get", note)).toBe("none");
  }
  // Once they are gone, the branch is B's.
  await rm(join(s.cwd, "private.txt"));
  expect(await summon(s, "claude", B, undefined, "gat-10-y")).toEqual(DONE);
  expect(await config(s, note)).toBe(B);
});

describe("what GitHub has is asked where the work goes", () => {
  /** The clone's main checkout alone has these settings, not the run's worktree. */
  async function onMain(s: Scene, text: string): Promise<void> {
    const file = join(s.dir, "on-main");
    await writeFile(file, text);
    await config(s, "includeIf.onbranch:main.path", file);
  }

  test.concurrent("a main checkout that takes A's address for B's", async () => {
    const s = await forked();
    // B has the commit, on a branch of another name, and A never got it.
    await commit(s, "-m", "private");
    await git(exec, ["push", "-q", url(B), `${BRANCH}:theirs`], s.cwd);
    await onMain(s, `[url "${url(B)}"]\n\tinsteadOf = ${url(A)}\n`);
    const outcome = await summon(s, "codex", A, () => changed(s));
    expect(await s.pushed()).toBe("");
    expect(outcome.reason).toContain("lead origin's own address somewhere else");
  });

  test.concurrent("a main checkout that rewrites the name origin, and not the address", async () => {
    const s = await forked();
    await commit(s, "-m", "private");
    await git(exec, ["push", "-q", url(B), `${BRANCH}:theirs`], s.cwd);
    // Both give the name origin another address; what it is in the worktree, neither rewrites.
    const https = "https://github.com/acme/widgets.git";
    await config(s, "remote.origin.url", https);
    await config(s, "url.git@github.com:.insteadOf", "https://github.com/");
    await onMain(s, `[url "${url(B)}"]\n\tinsteadOf = ${https}\n`);
    const outcome = await summon(s, "codex", A, () => changed(s));
    expect(await s.pushed()).toBe("");
    expect(outcome.reason).toContain("has commits GitHub lacked when the run began");
  });
});
