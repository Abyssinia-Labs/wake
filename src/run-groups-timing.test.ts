// The fourth and fifth PR 81 reviews: what happens while Wake waits for a
// listing, for the file, or for an agent to get ready.
import { expect, test } from "bun:test";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { processes } from "./processes";
import { endAll, endLeftovers } from "./run-groups";
import {
  agent,
  detached,
  dir,
  eachWithItsOwn,
  fakePs,
  file,
  kept,
  path,
  saved,
  started,
  until,
} from "./test-agents";
import { alive, pidIn } from "./test-processes";

eachWithItsOwn();

test("what a recovery finds is on the file before anything is signalled", async () => {
  const to = join(dir, "found");
  const snap = join(dir, "at-the-signal.json");
  // Asked to end, it keeps the file as it is then: all that a recovery cut off here leaves the next one.
  const script = `trap '/bin/cp ${file} ${snap}; exit 0' TERM; /bin/sleep 60 >/dev/null 2>&1 & echo $! > ${to}; wait`;
  const first = Bun.spawn(["/bin/sh", "-c", script], { detached: true, stdout: "ignore" });
  const child = await pidIn(to);
  started.push(first.pid, child);
  const lstart = Bun.spawnSync(["ps", "-o", "lstart=", "-p", String(first.pid)], {
    env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
  });
  const own = [[first.pid, lstart.stdout.toString().trim()]];
  await Bun.write(file, JSON.stringify([{ leader: first.pid, own }]));
  expect(await endLeftovers(file)).toBe(1);
  expect(alive(child)).toBe(false);
  expect(await Bun.file(snap).text()).toContain(`[${child},`);
  expect(await kept()).toEqual([]);
}, 20_000);

test("a ps that hangs and won't be asked to end holds up neither the listener nor an ending", async () => {
  const hangs = join(dir, "hangs");
  await fakePs(`[ -e ${hangs} ] && { trap '' TERM; /bin/sleep 9; }`);
  let gap = 0;
  let last = Date.now();
  const beat = setInterval(() => {
    gap = Math.max(gap, Date.now() - last);
    last = Date.now();
  }, 50);
  try {
    const to = join(dir, "hung-child");
    const stop = new AbortController();
    const recorded = agent(detached(to, "inherit"), { signal: stop.signal });
    const child = await pidIn(to);
    started.push(child);
    await until(async () => (await saved()).includes(`[${child},`));
    await Bun.write(hangs, "");
    const began = Date.now();
    stop.abort();
    const short = agent("exec /bin/sleep 60", { timeoutMs: 300 });
    expect((await short).timedOut).toBe(true);
    await recorded;
    // What was written down is ended without a new listing.
    expect(alive(child)).toBe(false);
    expect(Date.now() - began).toBeLessThan(5_000);
    expect(gap).toBeLessThan(1_500);
  } finally {
    clearInterval(beat);
    process.env.PATH = path;
  }
  // The one that hung is out of the next test's way.
  while (!(await processes())) await Bun.sleep(100);
}, 30_000);

test("a listing counts for when it was taken, however late it comes", async () => {
  const taken = join(dir, "taken");
  const real = Bun.which("ps");
  await fakePs(
    `/bin/sleep 0.4; out=$(${real} "$@"); echo x > ${taken}; /bin/sleep 0.6; printf '%s\\n' "$out"; exit 0`,
  );
  try {
    const to = join(dir, "late");
    const run = agent(detached(to, "ignore"), { leaveNothing: true });
    const child = await pidIn(to);
    started.push(child);
    // The next one taken has the child. Its agent is gone before the answer is there.
    await rm(taken, { force: true });
    await until(async () => await Bun.file(taken).exists());
    await Bun.write(`${to}.go`, "");
    expect(await run).toEqual({ code: 0, timedOut: false });
    expect(alive(child)).toBe(false);
  } finally {
    process.env.PATH = path;
  }
}, 30_000);

test("no agent starts once it was stopped, or the listener is stopping, while it got ready", async () => {
  await fakePs("/bin/sleep 0.4");
  try {
    for (const how of ["stop", "listener"]) {
      const ran = join(dir, `began-${how}`);
      const stop = new AbortController();
      const run = agent(`echo $$ > ${ran}; exec /bin/sleep 60`, {
        leaveNothing: true,
        signal: stop.signal,
      });
      if (how === "stop") stop.abort();
      else await endAll(200);
      const { code } = await Promise.race([run, Bun.sleep(5_000).then(() => ({ code: 0 }))]);
      expect(await Bun.file(ran).exists()).toBe(false);
      expect(code).toBe(143);
    }
  } finally {
    process.env.PATH = path;
    // One process runs all test files: the door is open again for whatever comes next.
    await endLeftovers(file);
  }
  expect(await agent("exit 0")).toEqual({ code: 0, timedOut: false });
}, 20_000);

// The sixth PR 81 review.
test("an agent that finished in time stays so, whatever happens while its last listing is awaited", async () => {
  await fakePs("/bin/sleep 1.2");
  try {
    const finish = async (how: "time" | "stop") => {
      const to = join(dir, `finished-${how}`);
      const stop = new AbortController();
      const run = agent(`/bin/sleep 60 >/dev/null 2>&1 & echo $! > ${to}; /bin/sleep 0.3`, {
        signal: stop.signal,
        ...(how === "time" ? { timeoutMs: 1_100 } : {}),
      });
      if (how === "stop") setTimeout(() => stop.abort(), 1_100);
      const child = await pidIn(to);
      started.push(child);
      return { how, ...(await run), left: alive(child) };
    };
    expect(await Promise.all([finish("time"), finish("stop")])).toEqual([
      { how: "time", code: 0, timedOut: false, left: true },
      { how: "stop", code: 0, timedOut: false, left: true },
    ]);
  } finally {
    process.env.PATH = path;
  }
}, 20_000);

test("a recovery whose second listing fails signals nothing it couldn't write down either", async () => {
  const to = join(dir, "second");
  const script = `/bin/sleep 60 >/dev/null 2>&1 & echo $! > ${to}; wait`;
  const first = Bun.spawn(["/bin/sh", "-c", script], { detached: true, stdout: "ignore" });
  const child = await pidIn(to);
  started.push(first.pid, child);
  const now = (await processes())?.rows.find((row) => row.pid === first.pid)?.started;
  const other = await mkdtemp(join(dir, "other-"));
  const crashed = join(other, "groups.json");
  const before = JSON.stringify([{ leader: first.pid, own: [[first.pid, now]] }]);
  await Bun.write(crashed, before);
  await chmod(other, 0o500);
  const used = join(dir, "once");
  await fakePs(`[ -e ${used} ] && exit 1; /usr/bin/touch ${used}`);
  try {
    expect(await endLeftovers(crashed)).toBe(0);
    expect([alive(first.pid), alive(child)]).toEqual([true, true]);
    expect(await Bun.file(crashed).text()).toBe(before);
  } finally {
    process.env.PATH = path;
    await chmod(other, 0o700);
  }
  // Once it can be written, they go.
  expect(await endLeftovers(crashed)).toBe(1);
  expect([alive(first.pid), alive(child)]).toEqual([false, false]);
}, 20_000);

test("what a recovery can't write down it doesn't signal, and a run of its own ends all the same", async () => {
  const home = await mkdtemp(join(dir, "home-"));
  const there = join(home, "groups.json");
  await endLeftovers(there);
  const to = join(dir, "unsaved");
  const stop = new AbortController();
  const run = agent(detached(to, "ignore"), { signal: stop.signal });
  const child = await pidIn(to);
  started.push(child);
  const leader = await (async () => {
    await until(async () =>
      (
        await Bun.file(there)
          .text()
          .catch(() => "")
      ).includes("leader"),
    );
    return JSON.parse(await Bun.file(there).text())[0].leader as number;
  })();
  const own = JSON.parse(await Bun.file(there).text())[0].own.slice(0, 1);
  const before = JSON.stringify([{ leader, own }]);
  // Another listener's folder, as it finds it: it can be read, and nothing written there.
  const other = await mkdtemp(join(dir, "other-"));
  const crashed = join(other, "groups.json");
  await Bun.write(crashed, before);
  await chmod(other, 0o500);
  expect(await endLeftovers(crashed)).toBe(0);
  expect([alive(leader), alive(child)]).toEqual([true, true]);
  expect(await Bun.file(crashed).text()).toBe(before);
  // Its own run, whose file can't be written either.
  stop.abort();
  await run;
  expect([alive(leader), alive(child)]).toEqual([false, false]);
  await chmod(other, 0o700);
}, 30_000);
