import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  changeConfig,
  keepPrivate,
  loadConfig,
  type Paths,
  paths,
  repoApproved,
  writeJson,
} from "./config";
import { plain } from "./log";

const dir = await mkdtemp(join(tmpdir(), "wake-config-"));
afterAll(() => rm(dir, { recursive: true, force: true }));

const modeOf = async (path: string): Promise<number> => (await stat(path)).mode & 0o777;

test("Wake's files are the person's alone, an older install's included", async () => {
  const home = join(dir, "home");
  const p: Paths = {
    home,
    config: join(home, "config.json"),
    state: join(home, "state.json"),
    paused: join(home, "paused"),
    worktrees: join(home, "worktrees"),
    made: join(home, "worktrees.json"),
    desks: join(home, "desks.json"),
    listener: join(home, "listener.lock"),
    groups: join(home, "groups.json"),
    branches: join(home, "branches.json"),
    fences: join(home, "fences"),
    clones: join(home, "clones.json"),
    daily: join(home, "daily.json"),
    attempts: join(home, "incidents.json"),
    fixes: join(home, "fixes.json"),
    asked: join(home, "asked-repos.json"),
    history: join(home, "runs.json"),
    stops: join(home, "stop"),
    activity: join(home, "runs"),
    rooms: join(home, "rooms"),
    log: join(dir, "logs", "wake.log"),
  };
  await writeJson(p.config, { apps: {} });
  expect(await modeOf(p.config)).toBe(0o600);
  await writeFile(p.state, "{}", { mode: 0o644 });
  await keepPrivate(p);
  expect(await modeOf(home)).toBe(0o700);
  expect(await modeOf(p.state)).toBe(0o600);
  expect(await modeOf(p.log)).toBe(0o600);
});

test("a log line can't carry a newline or a terminal escape", () => {
  expect(plain("GAT-1\n2026-01-01T00:00:00Z Forged\u001b[2J")).toBe(
    "GAT-1�2026-01-01T00:00:00Z Forged�[2J",
  );
});

test("approved repositories load in lower case, and nothing malformed survives", async () => {
  const home = join(dir, "repos-home");
  const saved = process.env.WAKE_HOME;
  process.env.WAKE_HOME = home;
  try {
    await writeJson(join(home, "config.json"), {
      repos: {
        "Gatherd.dev": ["Abyssinia-Labs/Gatherd", "../etc", 7, "abyssinia-labs/gatherd"],
        "x.dev": "abyssinia-labs/x",
      },
    });
    const config = await loadConfig();
    expect(config.repos).toEqual({ "gatherd.dev": ["abyssinia-labs/gatherd"] });
    expect(repoApproved(config, "gatherd.dev", "ABYSSINIA-LABS/gatherd")).toBe(true);
    expect(repoApproved(config, "x.dev", "abyssinia-labs/x")).toBe(false);
  } finally {
    if (saved === undefined) delete process.env.WAKE_HOME;
    else process.env.WAKE_HOME = saved;
  }
});

// The PR 68 review: under $WAKE_HOME the run tools found no record, because
// the listener wrote them in $WAKE_HOME and the tools read the fixed folder.
test("the run tools' records stay where the run tools read them, $WAKE_HOME or not", async () => {
  const { fenceDir } = await import("./run-fence");
  expect(paths({ WAKE_HOME: "/tmp/w" }, "darwin").fences).toBe(fenceDir("darwin"));
  expect(paths({}, "linux").fences).toBe(fenceDir("linux"));
});

async function atHome<T>(home: string, work: () => Promise<T>): Promise<T> {
  const saved = process.env.WAKE_HOME;
  process.env.WAKE_HOME = home;
  try {
    return await work();
  } finally {
    if (saved === undefined) delete process.env.WAKE_HOME;
    else process.env.WAKE_HOME = saved;
  }
}

// The PR 81 review, point 8: setup left it behind, and it came back with the approval.
test("consent for incidents goes with a repository's approval, and comes back with nothing", async () => {
  await atHome(join(dir, "consent-home"), async () => {
    const both = { "app.example": ["acme/widgets", "acme/other"] };
    changeConfig((now) => ({ ...now, repos: both, incidents: both }));
    expect((await loadConfig()).incidents).toEqual(both);
    // Setup changes the repositories chosen, and says nothing of incidents.
    changeConfig((now) => ({ ...now, repos: { "app.example": ["acme/other"] } }));
    expect((await loadConfig()).incidents).toEqual({ "app.example": ["acme/other"] });
    changeConfig((now) => ({ ...now, repos: both }));
    expect((await loadConfig()).incidents).toEqual({ "app.example": ["acme/other"] });
  });
});

// The second PR 81 review, point 4: of two removals at once, one came back.
test("two commands at once each change their own entry, and neither undoes the other", async () => {
  const home = join(dir, "at-once");
  const names = ["one", "two", "three", "four", "five", "six"].map((one) => `acme/${one}`);
  const all = { "app.example": names };
  await atHome(home, async () => changeConfig((now) => ({ ...now, repos: all, incidents: all })));
  const run = async (args: string[]): Promise<number> =>
    await Bun.spawn(
      [process.execPath, join(import.meta.dir, "cli.ts"), ...args, "--app", "app.example"],
      {
        env: { ...process.env, WAKE_HOME: home },
        stdout: "ignore",
        stderr: "ignore",
      },
    ).exited;
  const codes = await Promise.all([
    run(["incidents", "remove", "acme/one"]),
    run(["incidents", "remove", "acme/two"]),
    run(["incidents", "remove", "acme/three"]),
    run(["repos", "remove", "acme/four"]),
    run(["repos", "allow", "acme/seven"]),
  ]);
  expect(codes).toEqual([0, 0, 0, 0, 0]);
  const config = await atHome(home, loadConfig);
  expect(config.incidents).toEqual({ "app.example": ["acme/five", "acme/six"] });
  expect(new Set(config.repos["app.example"])).toEqual(
    new Set([...names.filter((one) => one !== "acme/four"), "acme/seven"]),
  );
}, 30_000);

test("a change waits for the one before it, and is made to what that one left", async () => {
  await atHome(join(dir, "in-turn"), async () => {
    changeConfig((now) => ({ ...now, maxRuns: 1 }));
    // Another process holds the lock, changes the file under it, and lets go.
    const file = paths().config;
    const script = `
      import { hold } from ${JSON.stringify(join(import.meta.dir, "lock.ts"))};
      const lock = hold(${JSON.stringify(`${file}.lock`)});
      console.log("held");
      await Bun.sleep(700);
      const now = await Bun.file(${JSON.stringify(file)}).json();
      await Bun.write(${JSON.stringify(file)}, JSON.stringify({ ...now, roots: ["/theirs"] }));
      lock.release();`;
    const other = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe" });
    await other.stdout.getReader().read();
    changeConfig((now) => ({ ...now, run: "herdr" }));
    expect(await loadConfig()).toMatchObject({ roots: ["/theirs"], run: "herdr", maxRuns: 1 });
    await other.exited;
  });
});

test("settings that can't be read are left as they are", async () => {
  await atHome(join(dir, "torn"), async () => {
    changeConfig((now) => now);
    await writeFile(paths().config, '{ "repos": {');
    expect(() => changeConfig((now) => ({ ...now, run: "herdr" }))).toThrow();
    expect(await Bun.file(paths().config).text()).toBe('{ "repos": {');
  });
});
