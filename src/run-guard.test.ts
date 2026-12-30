import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { realGuard } from "./run-guard";

const dir = await realpath(await mkdtemp(join(tmpdir(), "wake-guard-")));
afterAll(() => rm(dir, { recursive: true, force: true }));

// WAK-35: Codex 0.180's installer links twice, and with the second link
// denied its sandbox couldn't start it, so no Codex run on such a Mac began.
test("a command linked through another link stays readable, and nothing else beside it", async () => {
  const home = join(dir, "home");
  const all = join(home, ".codex", "packages", "standalone");
  await mkdir(join(all, "releases", "2", "bin"), { recursive: true });
  await mkdir(join(all, "releases", "1", "bin"), { recursive: true });
  await writeFile(join(all, "releases", "2", "bin", "codex"), "");
  await writeFile(join(home, ".codex", "auth.json"), "{}");
  await symlink("releases/2", join(all, "current"));
  await mkdir(join(home, ".local", "bin"), { recursive: true });
  await symlink(join(all, "current", "bin", "codex"), join(home, ".local", "bin", "codex"));
  const cwd = join(dir, "room");
  await mkdir(cwd);
  const { readDenials } = await realGuard(
    join(dir, "wake", "fences"),
    home,
  )({
    tool: "codex",
    app: {
      domain: "example.com",
      app: "wake-guard-test",
      agent: { id: "a1", name: "Codex" },
      httpBase: "https://example.com",
      pairedAt: 1,
    },
    cwd,
  });
  expect(readDenials).toEqual([join(home, ".codex", "auth.json"), join(all, "releases", "1")]);
});
