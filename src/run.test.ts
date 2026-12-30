import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClaudeRun } from "./claude";
import { defaults, type PairedApp, type Paths } from "./config";
import type { Summons } from "./contract";
import { exec } from "./exec";
import { type RunDeps, runSummons } from "./run";
import { roomOf } from "./run-place";
import { composePrompt } from "./run-prompt";
import { STOPPED } from "./stop";
import { oneAtATime } from "./turns";

const home = await mkdtemp(join(tmpdir(), "wake-run-"));
afterAll(() => rm(home, { recursive: true, force: true }));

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
  log: join(home, "wake.log"),
};
const app: PairedApp = {
  domain: "antescript.dev",
  app: "antescript",
  agent: { id: "a1", name: "Claude" },
  convexUrl: "wss://c",
  httpBase: "https://h",
  pairedAt: 1,
};
const page: Summons = {
  id: "s1",
  app: "antescript",
  kind: "mentioned",
  target: { kind: "page", ref: "Launch plan", url: "https://antescript.dev/p/1" },
  at: 1,
};

function deps(seen: ClaudeRun[], ok = true): RunDeps {
  return {
    exec,
    herdrUp: async () => false,
    newId: () => "11111111-2222-4333-8444-555555555555",
    claude: async (run) => {
      seen.push(run);
      return ok ? { ok: true } : { ok: false, reason: "Out of turns." };
    },
  };
}

describe("runSummons", () => {
  test("a tool that isn't signed in fails the run plainly, before anything is made", async () => {
    const seen: ClaudeRun[] = [];
    const outcome = await runSummons(page, { prompt: "Read the thread." }, app, {
      config: defaults(),
      paths: p,
      deps: { ...deps(seen), signedIn: async () => false },
      onStart: () => undefined,
    });
    expect(outcome.outcome).toBe("failed");
    expect(outcome.reason).toContain("claude auth login");
    expect(seen).toEqual([]);
  });

  test("a summons with no repository runs in the app's room with its tools only", async () => {
    const seen: ClaudeRun[] = [];
    const started: string[] = [];
    const outcome = await runSummons(page, { prompt: "Read the thread." }, app, {
      config: defaults(),
      paths: p,
      deps: deps(seen),
      onStart: (s) => started.push(s.cwd),
    });
    expect(outcome).toEqual({ id: "s1", outcome: "done" });
    expect(seen[0]?.cwd).toBe(join(home, "rooms", "antescript.dev"));
    expect(seen[0]?.defaultBranch).toBeUndefined();
    expect(seen[0]?.mcpServer).toBe("antescript");
    expect(started).toEqual([join(home, "rooms", "antescript.dev")]);
  });

  test("a missing clone fails without starting anything or naming local folders", async () => {
    const seen: ClaudeRun[] = [];
    const ticket = { ...page, repo: "abyssinia-labs/nowhere", branch: "gat-1-x" };
    const config = {
      ...defaults(),
      roots: [join(home, "empty")],
      repos: { "antescript.dev": ["abyssinia-labs/nowhere"] },
    };
    const outcome = await runSummons(ticket, { prompt: "x" }, app, {
      config,
      paths: p,
      deps: deps(seen),
      onStart: () => {},
    });
    expect(outcome.outcome).toBe("failed");
    expect(outcome.reason).not.toContain(home);
    expect(seen).toEqual([]);
  });

  test("a failed run carries Claude Code's reason", async () => {
    const outcome = await runSummons(page, { prompt: "x" }, app, {
      config: defaults(),
      paths: p,
      deps: deps([], false),
      onStart: () => {},
    });
    expect(outcome).toEqual({ id: "s1", outcome: "failed", reason: "Out of turns." });
  });

  test("the app hears the run started, by name, so the agent isn't asked to say it", async () => {
    const seen: ClaudeRun[] = [];
    const reports: unknown[] = [];
    let named = "";
    await runSummons(page, { prompt: "x" }, app, {
      config: defaults(),
      paths: p,
      deps: deps(seen),
      onStart: (s) => {
        named = s.name;
      },
      report: async (run) => {
        reports.push(run);
        return true;
      },
    });
    expect(named).toMatch(/^[a-z]+-[a-z]+$/);
    expect(reports).toEqual([
      { name: named, tool: "claude", session: "11111111-2222-4333-8444-555555555555" },
    ]);
    expect(seen[0]?.acknowledged).toBe(true);
    expect(seen[0]?.name).toBe(`Launch plan · ${named}`);
  });

  // The server's review: an app fails a claim it hears nothing of for a day,
  // so a run that goes on says so again while it does.
  test("a long run tells the app again that it is still going", async () => {
    const reports: unknown[] = [];
    const slow: RunDeps = {
      ...deps([]),
      claude: async () => {
        await Bun.sleep(60);
        return { ok: true };
      },
    };
    await runSummons(page, { prompt: "x" }, app, {
      config: defaults(),
      paths: p,
      deps: slow,
      onStart: () => {},
      heartbeatMs: 10,
      report: async (run) => {
        reports.push(run);
        return true;
      },
    });
    const count = reports.length;
    expect(count).toBeGreaterThanOrEqual(3);
    expect(new Set(reports.map((one) => JSON.stringify(one))).size).toBe(1);
    await Bun.sleep(40);
    // Not after the run ended.
    expect(reports.length).toBe(count);
  });

  test("an app without wake:started leaves the agent to say it is on it", async () => {
    const seen: ClaudeRun[] = [];
    await runSummons(page, { prompt: "x" }, app, {
      config: defaults(),
      paths: p,
      deps: deps(seen),
      onStart: () => {},
      report: async () => false,
    });
    expect(seen[0]?.acknowledged).toBe(false);
  });

  test("the prompt is the app's, with the summons and session at its foot", () => {
    const prompt = composePrompt({ prompt: "  Read the thread.\n" }, page, "sess");
    expect(prompt.startsWith("Read the thread.\n")).toBe(true);
    expect(prompt).toContain("Summons s1: mentioned, Launch plan");
    expect(prompt.endsWith("Session sess.")).toBe(true);
  });
});

describe("the security pass", () => {
  test("a repository this machine hasn't approved for the app is refused, with the fix", async () => {
    const seen: ClaudeRun[] = [];
    const ticket = { ...page, repo: "Abyssinia-Labs/Gatherd", branch: "gat-1-x" };
    const config = { ...defaults(), repos: { "other.dev": ["abyssinia-labs/gatherd"] } };
    const outcome = await runSummons(ticket, { prompt: "x" }, app, {
      config,
      paths: p,
      deps: deps(seen),
      onStart: () => {},
    });
    expect(outcome.outcome).toBe("failed");
    expect(outcome.reason).toContain(
      "wakectl repos allow abyssinia-labs/gatherd --app antescript.dev",
    );
    expect(seen).toEqual([]);
  });

  test("a room never leaves Wake's rooms folder", () => {
    expect(roomOf("/w/rooms", "gatherd")).toBe("/w/rooms/gatherd");
    for (const bad of ["..", "../..", "a/b", ""]) expect(() => roomOf("/w/rooms", bad)).toThrow();
  });

  test("two runs on one branch take turns; other branches don't wait", async () => {
    let inside = 0;
    let most = 0;
    const work = async (): Promise<void> => {
      inside += 1;
      most = Math.max(most, inside);
      await Bun.sleep(5);
      inside -= 1;
    };
    await Promise.all([
      oneAtATime("a#x", work),
      oneAtATime("a#x", async () => {
        throw new Error("a failed run frees the branch too");
      }).catch(() => undefined),
      oneAtATime("a#x", work),
    ]);
    expect(most).toBe(1);
    const order: string[] = [];
    await Promise.all([
      oneAtATime("a#y", async () => {
        await Bun.sleep(10);
        order.push("y");
      }),
      oneAtATime("a#z", async () => {
        order.push("z");
      }),
    ]);
    expect(order).toEqual(["z", "y"]);
  });
});

describe("a run its owner stops", () => {
  test("stopped while it waited its turn, nothing starts and the app hears why", async () => {
    const seen: ClaudeRun[] = [];
    const stopper = new AbortController();
    stopper.abort();
    const outcome = await runSummons(page, { prompt: "x" }, app, {
      config: defaults(),
      paths: p,
      deps: deps(seen),
      onStart: () => {},
      signal: stopper.signal,
    });
    expect(outcome).toEqual({ id: "s1", outcome: "failed", reason: STOPPED });
    expect(seen).toEqual([]);
  });

  test("stopped mid-run, the tool's own failure is reported as the stop", async () => {
    const stopper = new AbortController();
    const outcome = await runSummons(page, { prompt: "x" }, app, {
      config: defaults(),
      paths: p,
      deps: {
        ...deps([]),
        claude: async (run) => {
          expect(run.signal).toBe(stopper.signal);
          stopper.abort();
          return { ok: false, reason: "claude exited 143." };
        },
      },
      onStart: () => {},
      signal: stopper.signal,
    });
    expect(outcome).toEqual({ id: "s1", outcome: "failed", reason: STOPPED });
  });
});

describe("where a run goes", () => {
  async function started(run: "headless" | "herdr", herdrUp: boolean) {
    const modes: string[] = [];
    const herdr: boolean[] = [];
    const events: string[] = [];
    await runSummons(page, { prompt: "x" }, app, {
      config: { ...defaults(), run },
      paths: p,
      deps: {
        ...deps([]),
        herdrUp: async () => herdrUp,
        claude: async (claudeRun, how) => {
          modes.push(how.mode);
          claudeRun.onSession?.("t-1");
          return { ok: true };
        },
      },
      onStart: (s) => herdr.push(s.herdr),
      onEvent: (line) => events.push(line),
    });
    return { modes, herdr, events };
  }

  test("in herdr while it runs, the state says so from the start", async () => {
    const { modes, herdr, events } = await started("herdr", true);
    expect(modes).toEqual(["herdr"]);
    // The first start and the one when the session id is learnt.
    expect(herdr).toEqual([true, true]);
    expect(events).not.toContain("herdr is not running, so this run is headless");
  });

  test("herdr asked for but not running: headless, and said so", async () => {
    const { modes, herdr, events } = await started("herdr", false);
    expect(modes).toEqual(["headless"]);
    expect(herdr).toEqual([false, false]);
    expect(events).toContain("herdr is not running, so this run is headless");
  });

  test("headless asked for: herdr isn't looked for", async () => {
    const { modes, herdr } = await started("headless", true);
    expect(modes).toEqual(["headless"]);
    expect(herdr).toEqual([false, false]);
  });
});
