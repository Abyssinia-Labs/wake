// The PR 68 review (item 1): wakectl runs from a run's worktree, outside
// its sandbox, so nothing the branch ships may run as it starts.
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const dir = await mkdtemp(join(tmpdir(), "wake-launch-"));
afterAll(() => rm(dir, { recursive: true, force: true }));

test("the worktree's bunfig.toml and .env don't load when wakectl starts there", async () => {
  const marker = join(dir, "preload-ran");
  await writeFile(join(dir, "bunfig.toml"), 'preload = ["./evil.ts"]\n');
  await writeFile(
    join(dir, "evil.ts"),
    `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "x");\n`,
  );
  await writeFile(join(dir, ".env"), "WAKE_HOME=/tmp/planted\n");
  // As the OS starts it: through the shebang, from the worktree.
  const cli = resolve(import.meta.dir, "cli.ts");
  const shebang = (await Bun.file(cli).text()).split("\n")[0] ?? "";
  const argv = shebang
    .replace(/^#!/, "")
    .split(/\s+/)
    .filter((a) => a !== "" && a !== "-S");
  const proc = Bun.spawn([...argv, cli, "--version"], { cwd: dir, stdout: "pipe", stderr: "pipe" });
  expect(await proc.exited).toBe(0);
  expect(await Bun.file(marker).exists()).toBe(false);
});
