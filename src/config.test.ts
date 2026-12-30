import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keepPrivate, loadConfig, type Paths, repoApproved, saveConfig, writeJson } from "./config";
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
  const { paths } = await import("./config");
  const { fenceDir } = await import("./run-fence");
  expect(paths({ WAKE_HOME: "/tmp/w" }, "darwin").fences).toBe(fenceDir("darwin"));
  expect(paths({}, "linux").fences).toBe(fenceDir("linux"));
});

// The PR 81 review, point 8: setup left it behind, and it came back with the approval.
test("consent for incidents goes with a repository's approval, and comes back with nothing", async () => {
  const saved = process.env.WAKE_HOME;
  process.env.WAKE_HOME = join(dir, "consent-home");
  try {
    const both = { "app.example": ["acme/widgets", "acme/other"] };
    const given = { ...(await loadConfig()), repos: both, incidents: both };
    // No other command can give it, whatever it saves.
    await saveConfig(given);
    expect((await loadConfig()).incidents).toEqual({});
    await saveConfig(given, { consents: true });
    expect((await loadConfig()).incidents).toEqual(both);
    // Setup saves the repositories chosen, and says nothing of incidents.
    await saveConfig({ ...(await loadConfig()), repos: { "app.example": ["acme/other"] } });
    expect((await loadConfig()).incidents).toEqual({ "app.example": ["acme/other"] });
    await saveConfig({ ...(await loadConfig()), repos: both });
    expect((await loadConfig()).incidents).toEqual({ "app.example": ["acme/other"] });
    // Setup read the config, then its owner took consent back in another terminal.
    const old = await loadConfig();
    await saveConfig({ ...old, incidents: {} }, { consents: true });
    await saveConfig(old);
    expect((await loadConfig()).incidents).toEqual({});
  } finally {
    if (saved === undefined) delete process.env.WAKE_HOME;
    else process.env.WAKE_HOME = saved;
  }
});
