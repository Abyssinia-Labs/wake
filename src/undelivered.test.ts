// Which commits of an earlier run a later one may have (undelivered.ts); a
// Codex commit whose push failed is in destination.test.ts.
import { expect, setDefaultTimeout, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { exec, git } from "./exec";
import { BRANCH, changed, commit, scene, undelivered, why } from "./finish/scene.test";

setDefaultTimeout(30_000);

test.concurrent("commits a Claude Code run left are its follow-up's, but not for another repository", async () => {
  const s = await scene();
  await s.guard("claude");
  await commit(s, "-m", "half done");
  expect(await why(s.guard("claude"))).toBe("done");
  const said = await why(s.guard("claude", "acme/other"));
  expect(said).toContain("never reached GitHub");
  expect(said).toContain("made for acme/widgets");
  await s.push();
  expect(await s.pushed()).toBe("half done\n\n");
});

test.concurrent("a replacement doesn't hide a commit that never reached GitHub", async () => {
  const s = await changed(await scene());
  await writeFile(join(s.dir, "ssh"), "#!/bin/sh\nexit 255\n");
  await undelivered(s, "git or GitHub failed");
  await git(exec, ["replace", BRANCH, "main"], s.clone);
  expect(await why(s.guard("claude"))).toContain("never reached GitHub");
});
