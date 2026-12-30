// What the incident tests share: an origin with a released commit and a
// newer one, a clone of it, and an agent faked by each test.
import { expect } from "bun:test";
import { access, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClaudeResult, ClaudeRun } from "./claude";
import { defaults, type PairedApp, type Paths } from "./config";
import type { Outcome, Summons } from "./contract";
import { exec, git } from "./exec";
import { type RunDeps, runSummons } from "./run";

export const who = ["-c", "user.name=t", "-c", "user.email=t@t"];
export const REPO = "acme/widgets";
/** The released version that broke, and what the default branch has on top of it. */
export let live = "";
export let newest = "";
export let dir = "";
export let origin = "";
export let clone = "";
/** Wake's own files, empty for each test. */
export let paths: Paths;
let codexHome: string | undefined;
let ids = 0;

export async function commit(cwd: string, file: string, text = file): Promise<string> {
  await writeFile(join(cwd, file), text);
  await git(exec, ["add", file], cwd);
  await git(exec, [...who, "commit", "-qm", file], cwd);
  return await git(exec, ["rev-parse", "HEAD"], cwd);
}
export const there = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

export async function setUp(): Promise<void> {
  dir = await realpath(await mkdtemp(join(tmpdir(), "wake-incident-run-")));
  // Codex's worktrees sit under its home (worktree.ts): here, never the person's.
  codexHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = join(dir, "codex");
  origin = join(dir, "origin.git");
  clone = join(dir, "code", "widgets");
  await git(exec, ["init", "-q", "--bare", "-b", "main", origin]);
  await git(exec, ["clone", "-q", origin, clone]);
  live = await commit(clone, "live.txt");
  newest = await commit(clone, "unreleased.txt");
  await git(exec, ["push", "-q", "origin", "main"], clone);
  await git(exec, ["remote", "set-head", "origin", "main"], clone);
  // GitHub's address, which a summons names, fetched from the folder.
  const github = `https://github.com/${REPO}.git`;
  await git(exec, ["config", `url.${origin}.insteadOf`, github], clone);
  await git(exec, ["config", "remote.origin.url", github], clone);
}
export async function tearDown(): Promise<void> {
  if (codexHome === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = codexHome;
  await rm(dir, { recursive: true, force: true });
}
export function newHome(): void {
  const home = join(dir, `home-${ids++}`);
  const at = (name: string): string => join(home, name);
  paths = {
    home,
    config: at("config.json"),
    state: at("state.json"),
    paused: at("paused"),
    worktrees: at("worktrees"),
    made: at("worktrees.json"),
    branches: at("branches.json"),
    fences: at("fences"),
    clones: at("clones.json"),
    daily: at("daily.json"),
    attempts: at("incidents.json"),
    asked: at("asked-repos.json"),
    history: at("runs.json"),
    stops: at("stop"),
    activity: at("runs"),
    rooms: at("rooms"),
    log: at("wake.log"),
  };
}

export const app = (tool: "claude" | "codex"): PairedApp => ({
  domain: "app.example",
  app: "example",
  agent: { id: `a-${tool}`, name: tool },
  tool,
  httpBase: "https://app.example",
  pairedAt: 1,
});
export const fix = (branch: string, sha: string | undefined): Summons => ({
  id: `fix-${branch}`,
  app: "example",
  kind: "incident",
  target: { kind: "incident", ref: `INC-${branch}`, url: "https://app.example/i/1" },
  repo: REPO,
  branch,
  ...(sha ? { commit: sha } : {}),
  at: 1,
});
export const check = (sha: string): Summons => {
  const { branch: _branch, ...rest } = fix("check", sha);
  return { ...rest, id: "check", kind: "incident-check" };
};

export async function start(
  summons: Summons,
  tool: "claude" | "codex",
  agent: (run: ClaudeRun) => Promise<ClaudeResult>,
  o: { incidents?: Record<string, string[]>; deps?: Partial<RunDeps> } = {},
): Promise<Outcome> {
  return await runSummons(summons, { prompt: "Read it." }, app(tool), {
    config: {
      ...defaults(),
      run: "herdr",
      permissionMode: "auto",
      roots: [join(dir, "code")],
      repos: { "app.example": [REPO] },
      incidents: o.incidents ?? { "app.example": [REPO] },
    },
    paths,
    deps: {
      exec,
      herdrUp: async () => true,
      newId: () => `${String(ids++).padStart(8, "0")}-2222-4333-8444-555555555555`,
      claude: async (run, how) => {
        // In herdr it could wait on a question nobody is there to answer.
        expect(how.mode).toBe("headless");
        return await agent(run);
      },
      ...o.deps,
    },
    onStart: () => {},
  }).catch((error: Error) => ({ id: summons.id, outcome: "failed", reason: error.message }));
}
export const never = async (): Promise<ClaudeResult> => {
  throw new Error("no agent should start");
};
