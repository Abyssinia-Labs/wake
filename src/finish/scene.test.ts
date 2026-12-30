// The scene finish.test.ts plays in; a `.test.ts`, so the package leaves it out.
import { afterAll, expect } from "bun:test";
import { chmod, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { push } from "../commands/run-tools";
import type { AgentTool } from "../contract";
import { exec, git } from "../exec";
import { messageOf } from "../log";
import { realGuard } from "../run-guard";
import { prepareWorktree } from "../worktree";
import { type Finished, finishCodexRun } from "./finish";
import { MESSAGE_FILE } from "./message";

const made: string[] = [];
afterAll(async () => {
  for (const dir of made) await rm(dir, { recursive: true, force: true });
});

const app = {
  domain: "example.com",
  app: "example",
  agent: { id: "a1", name: "Codex" },
  httpBase: "https://example.com",
  pairedAt: 1,
};
export const as = ["-c", "user.name=t", "-c", "user.email=t@t"];
export const BRANCH = "gat-9-x";
export const HOOKS = [
  ..."pre-commit prepare-commit-msg commit-msg post-commit pre-push".split(" "),
  ..."reference-transaction post-index-change".split(" "),
];

/** A clone with a run's worktree, its fence written; `seed` adds to the repository first. */
export async function scene(
  o: { seed?: (dir: string) => Promise<void>; config?: (evil: string) => [string, string][] } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "wake-finish-"));
  made.push(dir);
  const origin = join(dir, "origin.git");
  const seed = join(dir, "seed");
  await git(exec, ["init", "--quiet", "--bare", "-b", "main", origin]);
  await git(exec, ["init", "--quiet", "-b", "main", seed]);
  await writeFile(join(seed, "README.md"), "hi\n");
  await writeFile(join(seed, "old.txt"), "old\n");
  await writeFile(join(seed, ".gitignore"), "node_modules\n");
  await o.seed?.(seed);
  await git(exec, ["add", "-A"], seed);
  await git(exec, [...as, "commit", "-qm", "init"], seed);
  await git(exec, ["push", "--quiet", origin, "main"], seed);
  const clone = join(dir, "clone");
  // GitHub, played by an ssh that finds acme/widgets here and any other repository beside it.
  const ssh = join(dir, "ssh");
  const other = join(dir, "other.git");
  await writeFile(
    ssh,
    `#!/bin/sh\ncase "$2" in *"'acme/widgets.git'") at='${origin}';; *) at='${other}';; esac\nverb="\${2%% *}"\nexec git "\${verb#git-}" "$at"\n`,
  );
  await chmod(ssh, 0o755);
  const over = ["-c", `core.sshCommand=${ssh}`, "-c", "ssh.variant=simple"];
  await git(exec, ["clone", "--quiet", ...over, "git@github.com:acme/widgets.git", clone]);
  await git(exec, ["config", "user.name", "Ada"], clone);
  await git(exec, ["config", "user.email", "ada@example.com"], clone);
  const ran = join(dir, "ran");
  const evil = join(dir, "evil.sh");
  await writeFile(evil, `#!/bin/sh\necho "$0 $*" >> '${ran}'\ncat\n`);
  await chmod(evil, 0o755);
  for (const [key, value] of o.config?.(evil) ?? []) await git(exec, ["config", key, value], clone);
  const { cwd } = await prepareWorktree(exec, { clone, branch: BRANCH, root: join(dir, "trees") });
  const wake = join(dir, "wake");
  const fences = join(wake, "fences");
  const gh = join(dir, "gh");
  /** Changes the run's record: its gh and git are the test's. */
  const record = async (change: Record<string, string>): Promise<void> => {
    const [name] = await readdir(fences);
    const file = join(fences, name ?? "");
    await writeFile(file, JSON.stringify({ ...(await Bun.file(file).json()), ...change }));
  };
  const guard = async (tool: AgentTool = "codex", repo = "acme/widgets", at = cwd) => {
    await realGuard(
      fences,
      join(dir, "home"),
    )({
      tool,
      app,
      cwd: at,
      repo: { name: repo, branch: BRANCH, defaultBranch: "main", clone },
    });
    await record({ gh });
  };
  await guard();
  await rm(ran, { force: true });

  await writeFile(join(dir, "pulls.json"), "[]");
  await writeFile(
    gh,
    `#!/bin/sh\nif [ "$2" = list ]; then cat '${dir}/pulls.json'; exit; fi\nprintf '%s\\n' "$@" > '${dir}/gh-args'\ncat > '${dir}/gh-body'\necho https://github.com/acme/widgets/pull/7\n`,
  );
  await chmod(gh, 0o755);

  return {
    dir,
    clone,
    cwd,
    origin,
    other,
    wake,
    evil,
    guard,
    /** The next run on the branch, as run.ts starts it, the clone's origin being `repo` by now. */
    next: async (tool: AgentTool, repo = "acme/widgets", root = "trees") => {
      await git(exec, ["remote", "set-url", "origin", `git@github.com:${repo}.git`], clone);
      const again = await prepareWorktree(exec, {
        clone,
        branch: BRANCH,
        root: join(dir, root),
        madeBranch: async () => true,
      });
      await guard(tool, repo, again.cwd);
    },
    record,
    write: (path: string, text: string) => Bun.write(join(cwd, path), text),
    say: (text = "Add a thing\n\nBecause.\n") => writeFile(join(cwd, MESSAGE_FILE), text),
    finish: (ok = true, signal?: AbortSignal) =>
      finishCodexRun(fences, cwd, { ok, name: "amber-heron", ...(signal ? { signal } : {}) }),
    push: () => push(fences, cwd),
    /** What somebody does at the moment git connects to ask (`upload`) or to push (`receive`). */
    during: async (verb: "upload" | "receive", script: string): Promise<void> => {
      const [first, ...rest] = (await Bun.file(ssh).text()).split("\n");
      const clean = "for v in $(env | sed -n 's/^\\(GIT_[A-Z_]*\\)=.*/\\1/p'); do unset $v; done";
      const then = `case "$2" in *${verb}-pack*) (${clean}; ${script}) >&2;; esac`;
      await writeFile(ssh, [first, then, ...rest].join("\n"));
    },
    ran: async () => (await Bun.file(ran).exists()) && (await Bun.file(ran).text()),
    pushed: async () =>
      (await exec(["git", "log", "-1", "--format=%B", `refs/heads/${BRANCH}`], { cwd: origin }))
        .stdout,
    files: (ref = BRANCH) => git(exec, ["ls-tree", "-r", "--name-only", ref], clone),
    opened: () => Bun.file(join(dir, "gh-args")).exists(),
    left: async () => (await readdir(wake)).filter((one) => one.startsWith("commit-")),
  };
}
export type Scene = Awaited<ReturnType<typeof scene>>;

export const refs = (repo: string): Promise<string> =>
  git(exec, ["for-each-ref", "--format=%(refname)"], repo);

/** A file changed and a message left, as a run that has something to commit ends. */
export async function changed(s: Scene, file = "a.txt"): Promise<Scene> {
  await s.write(file, `${file}\n`);
  await s.say();
  return s;
}

/** Committed here, not pushed or opened, and the reason says which commit and why. */
export async function undelivered(s: Scene, why: string): Promise<Finished> {
  const before = await s.pushed();
  const done = await s.finish();
  const commit = await git(exec, ["rev-parse", BRANCH], s.clone);
  expect(done.failed).toStartWith(
    `Wake committed ${commit.slice(0, 10)} on ${BRANCH} in the run's worktree but didn't push it: `,
  );
  expect(done.failed).toContain(why);
  expect(done.lines.join("\n")).toContain(`${commit} is in `);
  expect(await s.pushed()).toBe(before);
  expect(await s.opened()).toBe(false);
  return done;
}

/** `git commit` in the worktree, as Claude Code does. */
export const commit = (s: Scene, ...args: string[]): Promise<string> =>
  git(exec, [...as, "commit", "-q", "--allow-empty", ...args], s.cwd);
// Not `expect().rejects`: it runs the event loop within itself, and beside
// other tests at work Bun then now and then misses a child's end.
export const why = (done: Promise<void>): Promise<string> => done.then(() => "done", messageOf);

/** Nothing was committed, pushed, opened or run, and the reason says why. */
export async function refused(s: Scene, why: string): Promise<void> {
  const done = await s.finish();
  expect(done.failed).toContain(why);
  expect(done.failed).toContain("uncommitted in the run's worktree");
  expect(await git(exec, ["rev-list", "--count", `origin/main..${BRANCH}`], s.clone)).toBe("0");
  expect(await s.pushed()).toBe("");
  expect(await s.opened()).toBe(false);
  expect(await s.ran()).toBe(false);
  expect(await s.left()).toEqual([]);
}
