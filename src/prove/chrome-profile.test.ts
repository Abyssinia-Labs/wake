// What a Wake that was killed leaves of its browser, and who may remove it.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { processes } from "../processes";
import { findChrome } from "./chrome";
import { newProfile, sweepProfiles } from "./chrome-profile";

const before = process.env.TMPDIR;
let dir = "";
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "wake-profiles-"));
  process.env.TMPDIR = dir;
});
afterEach(async () => {
  if (before === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = before;
  await rm(dir, { recursive: true, force: true });
});

const MARK = "wake-profile.json";
/** No process has this number: it is past the most that macOS and Linux give out. */
const GONE = 2 ** 30;
async function folder(name: string, mark: unknown): Promise<string> {
  const its = join(dir, name);
  await mkdir(its);
  if (mark !== undefined) await writeFile(join(its, MARK), JSON.stringify(mark));
  return name;
}
const left = { made: "wake", pid: GONE, started: "Mon Jan  1 00:00:00 2024", group: GONE };

test("removes only a folder with Wake's own mark, whose Wake and Chrome are gone", async () => {
  const me = (await processes())?.rows.find((row) => row.pid === process.ppid);
  if (!me) throw new Error("ps lists no parent");
  await folder("wake-chrome-left", left);
  await folder("wake-chrome-never-ran", { ...left, group: null });
  // Its number is somebody else's by now.
  await folder("wake-chrome-reused", { ...left, pid: me.pid });
  const stay = [
    await folder("wake-chrome-of-another-wake", { ...left, pid: me.pid, started: me.started }),
    await folder("wake-chrome-of-one-unknown", { ...left, pid: me.pid, started: "" }),
    await folder("wake-chrome-still-going", { ...left, group: me.group }),
    await folder("wake-chrome-unmarked", undefined),
    await folder("wake-chrome-foreign", { ...left, made: "somebody" }),
    await folder("wake-chrome-broken", { ...left, group: "none" }),
    await folder("another-folder", left),
  ];
  // Somebody else's folder, that a link pretends is one.
  const outside = join(dir, "outside");
  await mkdir(outside);
  await writeFile(join(outside, MARK), JSON.stringify(left));
  await symlink(outside, join(dir, "wake-chrome-link"));
  expect(await sweepProfiles()).toBe(3);
  expect((await readdir(dir)).sort()).toEqual([...stay, "outside", "wake-chrome-link"].sort());
  expect(await readdir(outside)).toEqual([MARK]);
});

test("leaves this Wake's own alone while it uses them", async () => {
  const one = await newProfile();
  expect(await sweepProfiles()).toBe(0);
  one.usedBy(GONE);
  expect(await sweepProfiles()).toBe(0);
  await one.remove();
  expect(await readdir(dir)).toEqual([]);
});

const program = await findChrome();
test.skipIf(program === null)(
  "takes away what a Wake that was killed left, not before its Chrome is gone",
  async () => {
    const script = `import { startChrome } from ${JSON.stringify(join(import.meta.dir, "chrome.ts"))};
    await startChrome(${JSON.stringify(program)}, { proxy: "http://a:b@127.0.0.1:9" });
    process.stdout.write("up"); setInterval(() => {}, 1000);`;
    const wake = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", env: process.env });
    const { value } = await wake.stdout.getReader().read();
    expect(Buffer.from(value ?? []).toString()).toBe("up");
    const [name = ""] = await readdir(dir);
    expect(name).toStartWith("wake-chrome-");
    const { group } = await Bun.file(join(dir, name, MARK)).json();
    expect(await sweepProfiles()).toBe(0);
    wake.kill("SIGKILL");
    await wake.exited;
    // Its Chrome ends by itself once nobody holds its pipe.
    const until = Date.now() + 15_000;
    while (Date.now() < until && (await processes())?.rows.some((row) => row.group === group)) {
      await Bun.sleep(100);
    }
    expect(await sweepProfiles()).toBe(1);
    expect(await readdir(dir)).toEqual([]);
  },
  30_000,
);
