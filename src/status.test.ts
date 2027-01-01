import { expect, test } from "bun:test";
import { statusLines } from "./commands/status";
import { defaults } from "./config";

const config = {
  ...defaults(),
  roots: ["/Users/m/Projects"],
  apps: {
    "gatherd.dev": {
      domain: "gatherd.dev",
      app: "gatherd",
      agent: { id: "a1", name: "Claude" },
      convexUrl: "wss://c",
      httpBase: "https://h",
      pairedAt: 1,
    },
  },
};

test("running: the listener, each app's connection, the runs and how they are set up", () => {
  process.env.NO_COLOR = "1";
  const lines = statusLines({
    config,
    paused: true,
    now: 30 * 60_000,
    state: {
      pid: 7,
      startedAt: 0,
      updatedAt: 0,
      apps: { "gatherd.dev": { agent: "Claude", connected: true, unpaired: false } },
      runs: [
        {
          app: "gatherd",
          ref: "GAT-20",
          sessionId: "s-1",
          cwd: "/w/gat-20",
          startedAt: 10 * 60_000,
        },
        {
          app: "gatherd",
          ref: "GAT-21",
          sessionId: "s-2",
          cwd: "/w/gat-21",
          startedAt: 20 * 60_000,
          waiting: {
            since: 27 * 60_000,
            what: "Bash command · git push · Do you want to proceed?",
          },
        },
      ],
    },
  }).join("\n");
  expect(lines).toContain("● listening · pid 7 · up 30 min");
  expect(lines).toContain("paused");
  expect(lines).toMatch(/● gatherd\.dev\s+Claude\s+Claude Code\s+listening/);
  expect(lines).toMatch(/GAT-20\s+20 min/);
  expect(lines).toContain("claude --resume s-1");
  expect(lines).toContain("! GAT-21");
  expect(lines).toContain(
    "waiting for you in herdr, 3 min: Bash command · git push · Do you want to proceed?",
  );
  expect(lines.match(/waiting for you/g)).toHaveLength(1);
  expect(lines).toMatch(/permissions\s+acceptEdits/);
  expect(lines).toMatch(/model\s+Claude Code's default/);
  const chosen = statusLines({
    config: { ...config, models: { claude: { model: "opus", effort: "high" } } },
    paused: false,
    now: 0,
    state: null,
  }).join("\n");
  expect(chosen).toMatch(/model\s+Claude Code · opus, high effort/);
  delete process.env.NO_COLOR;
});

test("not running, and nothing paired: says what to do", () => {
  process.env.NO_COLOR = "1";
  const lines = statusLines({
    config: { ...config, apps: {} },
    paused: false,
    now: 0,
    state: null,
  }).join("\n");
  expect(lines).toContain("○ not running · wakectl install");
  expect(lines).toContain("wakectl pair <domain> <code>");
  delete process.env.NO_COLOR;
});

test("says which repositories each app may run in, or that runs are refused", () => {
  process.env.NO_COLOR = "1";
  const none = statusLines({ config, paused: false, now: 0, state: null }).join("\n");
  expect(none).toContain("none approved");
  const some = statusLines({
    config: { ...config, repos: { "gatherd.dev": ["abyssinia-labs/gatherd"] } },
    paused: false,
    now: 0,
    state: null,
  }).join("\n");
  expect(some).toContain("abyssinia-labs/gatherd");
  expect(some).not.toContain("none approved");
});

test("a newer Wake that waits to take over is said, with the one that listens", () => {
  process.env.NO_COLOR = "1";
  const state = { pid: 7, startedAt: 0, updatedAt: 0, apps: {}, runs: [], version: "0.9.0" };
  const said = (over: object): string =>
    statusLines({ config, paused: false, now: 0, state: { ...state, ...over } }).join("\n");
  expect(said({})).toContain("· 0.9.0");
  expect(said({})).not.toContain("installed");
  expect(said({ next: "0.9.1", renews: true })).toContain("Wake 0.9.1 is installed · takes over");
  expect(said({ next: "0.9.1", renews: false })).toContain("start the listener again");
});
