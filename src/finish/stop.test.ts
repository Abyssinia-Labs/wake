// A run its owner stops while Wake finishes it (the second PR 80 review,
// item 3): nothing more is published, the command at work ends, and the
// person hears what had already gone out.
import { expect, setDefaultTimeout, test } from "bun:test";
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { exec, git } from "../exec";
import type { Finished } from "./finish";
import { BRANCH, changed, type Scene, scene } from "./scene.test";

setDefaultTimeout(30_000);

const HANG = 25;
const made = (s: Scene): Promise<string> =>
  git(exec, ["rev-list", "--count", `main..${BRANCH}`], s.clone);

/** Stops the run once the file `now` is there, and expects the hanging command to end with it. */
async function stoppedAt(s: Scene): Promise<Finished> {
  const stop = new AbortController();
  const done = s.finish(true, stop.signal);
  while (!(await Bun.file(join(s.dir, "now")).exists())) await Bun.sleep(20);
  const at = Date.now();
  stop.abort();
  const finished = await done;
  expect(Date.now() - at).toBeLessThan((HANG - 10) * 1000);
  expect(await s.left()).toEqual([]);
  return finished;
}
const hang = (s: Scene): string => `touch '${join(s.dir, "now")}'; sleep ${HANG}`;

test.concurrent("before it commits, nothing is committed", async () => {
  const s = await changed(await scene());
  const slow = join(s.dir, "git");
  await writeFile(
    slow,
    `#!/bin/sh\ncase "$*" in *commit-tree*) ${hang(s)};; esac\nexec git "$@"\n`,
  );
  await chmod(slow, 0o755);
  await s.record({ git: slow });
  const done = await stoppedAt(s);
  expect(done.reached).toBeUndefined();
  expect(done.lines.at(-1)).toContain("Wake had committed nothing");
  expect(await made(s)).toBe("0");
});

test.concurrent("before it pushes, nothing is pushed", async () => {
  const s = await changed(await scene());
  await s.during("upload", hang(s));
  const done = await stoppedAt(s);
  expect(done.reached).toContain("in the run's worktree, and pushed nothing");
  expect(await made(s)).toBe("1");
  expect(await s.pushed()).toBe("");
});

test.concurrent("while it pushes, the push ends, and no pull request follows", async () => {
  const s = await changed(await scene());
  await s.during("receive", hang(s));
  const done = await stoppedAt(s);
  expect(done.reached).toContain("which may be on GitHub");
  expect(await s.pushed()).toBe("");
  expect(await s.opened()).toBe(false);
});

test.concurrent("before it opens the pull request, none is opened", async () => {
  const s = await changed(await scene());
  const gh = join(s.dir, "gh");
  const works = await Bun.file(gh).text();
  await writeFile(gh, works.replace("then cat", `then ${hang(s)}; cat`));
  const done = await stoppedAt(s);
  expect(done.reached).toContain("and opened no pull request");
  expect(await s.pushed()).toContain("Add a thing");
  expect(await s.opened()).toBe(false);
});
