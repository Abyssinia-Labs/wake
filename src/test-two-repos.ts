// What the tests of a branch's repository share: a clone that two
// repositories can be the origin of, A (acme/widgets) and B (acme/other),
// and a summons for it through runSummons, as the listener calls it.
import { afterAll, beforeAll, expect } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaults, type Paths, paths } from "./config";
import type { AgentTool, Outcome } from "./contract";
import { reasonFor } from "./errors";
import { exec, git } from "./exec";
import { finishCodexRun } from "./finish/finish";
import { BRANCH, refs, type Scene, scene } from "./finish/scene.test";
import { runSummons } from "./run";
import { realGuard } from "./run-guard";

export const TOOLS = ["codex", "claude", "cursor"] as const;
export const ref = `refs/heads/${BRANCH}`;
export const KEY = `branch.${BRANCH}.wakeRepository`;
export const [A, B] = ["acme/widgets", "acme/other"] as const;
export const url = (repo: string): string => `git@github.com:${repo}.git`;

/** Where Codex would make a worktree of its own: never the person's ~/.codex. */
export function ownCodexHome(): void {
  const codexHome = process.env.CODEX_HOME;
  let ours = "";
  beforeAll(async () => {
    ours = await mkdtemp(join(tmpdir(), "wake-codex-"));
    process.env.CODEX_HOME = ours;
  });
  afterAll(async () => {
    if (codexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = codexHome;
    await rm(ours, { recursive: true, force: true });
  });
}

export const config = (s: Scene, ...args: string[]): Promise<string> =>
  git(exec, ["config", ...args], s.clone);
/** The branch as one no run has been on yet. */
export const forget = async (s: Scene): Promise<void> => {
  await config(s, "--unset", KEY);
};
export const point = async (s: Scene, repo: string): Promise<void> => {
  await config(s, "remote.origin.url", url(repo));
};

/** The scene with B there too, a fork: all A has, and nothing of the branch. */
export async function forked(): Promise<Scene> {
  const s = await scene();
  await git(exec, ["clone", "--quiet", "--bare", s.origin, s.other]);
  const p = placesOf(s);
  await writeFile(p.made, JSON.stringify([s.cwd]));
  await writeFile(p.branches, JSON.stringify([`${s.clone}#${BRANCH}`]));
  return s;
}

export function placesOf(s: Scene): Paths {
  const keys = Object.keys(paths());
  const all = Object.fromEntries(keys.map((key) => [key, join(s.wake, key)]));
  return { ...(all as unknown as Paths), home: s.wake };
}

/** A summons for the branch, as the listener runs it; `play` is what its agent does. */
export function summon(
  s: Scene,
  tool: AgentTool,
  repo: string,
  play: () => Promise<unknown> = async () => {},
  branch: string = BRANCH,
): Promise<Outcome> {
  const p = placesOf(s);
  const target = { kind: "ticket", ref: "GAT-9", url: "https://example.com/t/9" };
  const agent = { id: "a1", name: tool, tool };
  return runSummons(
    { id: "s1", app: "example", kind: "assigned", target, repo, branch, at: 1 },
    { prompt: "Fix it." },
    { domain: "example.com", app: "example", agent, httpBase: "https://h", pairedAt: 1 },
    {
      config: { ...defaults(), roots: [s.dir], repos: { "example.com": [A, B] } },
      paths: p,
      deps: {
        exec,
        herdrUp: async () => false,
        newId: () => crypto.randomUUID(),
        guard: async (o) => {
          const guarded = await realGuard(p.fences, join(s.dir, "home"))(o);
          await s.record({ gh: join(s.dir, "gh") });
          return guarded;
        },
        finish: (cwd, o) => finishCodexRun(p.fences, cwd, o),
        claude: async () => {
          await play();
          return { ok: true };
        },
      },
      onStart: () => {},
    },
    // As the scheduler tells the app of a run that threw.
  ).catch((error) => ({ id: "s1", outcome: "failed", reason: reasonFor(error) }));
}

export const DONE = { id: "s1", outcome: "done" } as const;
/** A run for B, which would publish all it finds: refused, and B has what it had. */
export async function keptFromB(s: Scene, reason: string, branch = BRANCH): Promise<void> {
  const all = async (): Promise<void> => {
    await s.write("b.txt", "b\n");
    await s.say();
  };
  const outcome = await summon(s, "codex", B, all, branch);
  expect(await refs(s.other)).toBe("refs/heads/main");
  expect(outcome.outcome).toBe("failed");
  expect(outcome.reason).toContain(reason);
}
export const BELONGS = `belongs to ${A}, and this clone is now for ${B}. Point origin back, or delete the branch.`;
export const leave = (s: Scene) => (): Promise<unknown> => s.write("private.txt", "mine\n");
