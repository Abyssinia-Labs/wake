// The second PR 81 review, point 6: two listeners each counted runs in their
// own memory, so twice the limit went at once, and one tidied away the
// folder the other's check was in.
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { becomeListener } from "./listener-lock";
import { hold } from "./lock";

const dir = await mkdtemp(join(tmpdir(), "wake-one-"));
afterAll(() => rm(dir, { recursive: true, force: true }));

/** Another process that becomes the listener of `file`, and stays. */
async function other(file: string) {
  const script = `
    import { becomeListener } from ${JSON.stringify(join(import.meta.dir, "listener-lock.ts"))};
    becomeListener({ listener: ${JSON.stringify(file)} });
    // Nothing in the process still refers to it.
    Bun.gc(true);
    console.log("listening");
    setInterval(() => {}, 1000);`;
  const proc = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe" });
  await proc.stdout.getReader().read();
  return proc;
}

test("a second listener says who listens, and one that was killed holds nothing", async () => {
  const listener = join(dir, "home", "listener.lock");
  const first = await other(listener);
  expect(() => becomeListener({ listener })).toThrow(`as process ${first.pid}`);
  first.kill("SIGKILL");
  await first.exited;
  const mine = becomeListener({ listener });
  expect(hold(listener)).toBeNull();
  mine.release();
});

test("`wakectl listen` itself stops there, and touches nothing of the first one's", async () => {
  const home = join(dir, "second");
  const first = await other(join(home, "listener.lock"));
  const second = Bun.spawn([process.execPath, join(import.meta.dir, "cli.ts"), "listen"], {
    env: { ...process.env, WAKE_HOME: home, NO_COLOR: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(second.stdout).text(),
    new Response(second.stderr).text(),
    second.exited,
  ]);
  expect(code).toBe(1);
  expect(out + err).toContain(`Wake is listening already, as process ${first.pid}`);
  expect(await Bun.file(join(home, "state.json")).exists()).toBe(false);
  first.kill();
  await first.exited;
});

test("two listeners with files of their own don't mind each other", () => {
  const one = becomeListener({ listener: join(dir, "a", "listener.lock") });
  const two = becomeListener({ listener: join(dir, "b", "listener.lock") });
  one.release();
  two.release();
});
