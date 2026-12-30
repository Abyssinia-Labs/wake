// Wake's own git runs outside every sandbox, and waits on hosts: it is ended
// as every other command of Wake's is (proc-end.ts), and it takes turns.
import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "./clean-git";
import { fetchOrigin } from "./commit";
import type { Exec } from "./exec";
import { endAll, endLeftovers } from "./run-groups";
import { alive, pidIn } from "./test-processes";

const dir = await mkdtemp(join(tmpdir(), "wake-clean-git-"));
afterAll(() => rm(dir, { recursive: true, force: true }));

test("a stopping listener ends Wake's own git with what it started, and starts no more", async () => {
  const file = join(dir, "child");
  const child = `(trap '' TERM; exec >/dev/null 2>&1; sh -c 'echo $PPID' > ${file}; while :; do sleep 1; done) &`;
  const o = { cwd: dir, env: { PATH: process.env.PATH ?? "" } };
  const going = spawn(["sh", "-c", `${child} sleep 60`], o);
  const pid = await pidIn(file);
  await endAll(300);
  expect(alive(pid)).toBe(false);
  expect((await going).code).not.toBe(0);
  expect((await spawn(["true"], o)).code).toBe(143);
  await endLeftovers(join(dir, "groups.json"));
  expect((await spawn(["cat"], { ...o, stdin: "a\0b" })).stdout.toString()).toBe("a\0b");
});

test("two runs never fetch into one clone at once, whatever path each knows it by", async () => {
  const [clone, link] = [join(dir, "clone"), join(dir, "link")];
  await mkdir(clone);
  await symlink(clone, link);
  let [now, most] = [0, 0];
  const run: Exec = async () => {
    now += 1;
    most = Math.max(most, now);
    await Bun.sleep(20);
    now -= 1;
    return { code: 0, stdout: "ref: refs/heads/main\tHEAD\n", stderr: "" };
  };
  await Promise.all([fetchOrigin(run, clone), fetchOrigin(run, link)]);
  expect(most).toBe(1);
  // Nor before a run has read what its own fetch found: the next may be another repository's.
  let during = -1;
  const read = async (): Promise<void> => {
    for (let i = 0; i < 10; i += 1) {
      during = Math.max(during, now);
      await Bun.sleep(5);
    }
  };
  await Promise.all([fetchOrigin(run, clone, "a", read), fetchOrigin(run, link)]);
  expect(during).toBe(0);
});
