// What the app hears when Wake can't finish a Codex run (run.ts).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClaudeResult } from "../claude";
import { defaults, type PairedApp, type Paths, paths } from "../config";
import type { Outcome, Summons } from "../contract";
import { exec, git } from "../exec";
import { runSummons } from "../run";
import type { Finished } from "./finish";

let dir = "";
const codexHome = process.env.CODEX_HOME;

beforeAll(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "wake-outcome-")));
  // Where Codex's worktrees go: never the person's own ~/.codex.
  process.env.CODEX_HOME = join(dir, "codex");
  const clone = join(dir, "roots", "widgets");
  const origin = join(dir, "origin.git");
  await git(exec, ["init", "--quiet", "-b", "main", clone]);
  await writeFile(join(clone, "a.txt"), "a\n");
  await git(exec, ["add", "."], clone);
  await git(exec, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"], clone);
  await git(exec, ["clone", "--quiet", "--bare", clone, origin]);
  const url = "https://github.com/acme/widgets.git";
  await git(exec, ["remote", "add", "origin", url], clone);
  await git(exec, ["config", `url.${origin}.insteadOf`, url], clone);
});

afterAll(async () => {
  if (codexHome === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = codexHome;
  await rm(dir, { recursive: true, force: true });
});

const app: PairedApp = {
  domain: "example.com",
  app: "example",
  agent: { id: "a1", name: "Codex", tool: "codex" },
  convexUrl: "wss://c",
  httpBase: "https://h",
  pairedAt: 1,
};
const summons: Summons = {
  id: "s1",
  app: "example",
  kind: "assigned",
  target: { kind: "ticket", ref: "GAT-9", url: "https://example.com/t/9" },
  repo: "acme/widgets",
  branch: "gat-9-x",
  at: 1,
};

async function outcomeOf(
  result: ClaudeResult,
  finished: Finished,
  stop = new AbortController(),
): Promise<{ outcome: Outcome; asked: unknown[]; lines: string[] }> {
  const home = join(dir, "wake");
  const p: Paths = {
    ...(Object.fromEntries(
      Object.keys(paths()).map((key) => [key, join(home, key)]),
    ) as unknown as Paths),
    home,
  };
  const asked: unknown[] = [];
  const lines: string[] = [];
  const outcome = await runSummons(summons, { prompt: "Fix it." }, app, {
    config: {
      ...defaults(),
      roots: [join(dir, "roots")],
      repos: { [app.domain]: ["acme/widgets"] },
    },
    paths: p,
    deps: {
      exec,
      herdrUp: async () => false,
      newId: () => "11111111-2222-4333-8444-555555555555",
      claude: async () => result,
      finish: async (_, o) => {
        asked.push({ ok: o.ok, name: o.name });
        expect(o.signal).toBe(stop.signal);
        if (finished.reached) stop.abort();
        return finished;
      },
    },
    onStart: () => {},
    signal: stop.signal,
    onEvent: (line) => lines.push(line),
  });
  return { outcome, asked, lines };
}

test("a refused change fails the run, with the reason; a finished one is done", async () => {
  const refused = await outcomeOf(
    { ok: true },
    { lines: ["said"], failed: "Wake didn't commit it." },
  );
  expect(refused.outcome).toEqual({
    id: "s1",
    outcome: "failed",
    reason: "Wake didn't commit it.",
  });
  expect(refused.lines).toContain("said");
  const done = await outcomeOf({ ok: true }, { lines: [] });
  expect(done.outcome).toEqual({ id: "s1", outcome: "done" });
  // The tool's own failure is the one people read, and Wake knows not to commit.
  const failed = await outcomeOf({ ok: false, reason: "Usage limit." }, { lines: [], failed: "x" });
  expect(failed.outcome.reason).toBe("Usage limit.");
  expect(failed.asked).toEqual([{ ok: false, name: expect.any(String) }]);
});

// The second PR 80 review, item 3.
test("a run stopped while Wake finishes it is never done, and says what went out", async () => {
  const { outcome } = await outcomeOf({ ok: true }, { lines: [], reached: "Wake had pushed it." });
  expect(outcome).toEqual({
    id: "s1",
    outcome: "failed",
    reason: "Stopped by its owner. Wake had pushed it.",
  });
});
