// Wake's run tools (the 2026-12-03 review, C3), against real git: what an
// agent may push, fetch or ask gh outside its sandbox.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { bodyFromFile, cleanEnv, fenceHere } from "./commands/run-tools";
import { exec, git } from "./exec";
import { findFence } from "./run-fence";
import { pushAfterRun, realGuard } from "./run-guard";
import { fetchArgs, ghCall, pushArgs, Refused } from "./run-tools";
import { prepareWorktree } from "./worktree";

let dir = "";
let clone = "";
let origin = "";
let cwd = "";
let fences = "";

const app = {
  domain: "example.com",
  app: "example",
  agent: { id: "a1", name: "Claude Code" },
  httpBase: "https://example.com",
  pairedAt: 1,
};

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "wake-run-tools-"));
  origin = join(dir, "origin.git");
  const seed = join(dir, "seed");
  await git(exec, ["init", "--quiet", "--bare", "-b", "main", origin]);
  await git(exec, ["init", "--quiet", "-b", "main", seed]);
  await writeFile(join(seed, "README.md"), "hi\n");
  await git(exec, ["add", "."], seed);
  await git(exec, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"], seed);
  await git(exec, ["push", "--quiet", origin, "main"], seed);
  clone = join(dir, "clone");
  await git(exec, ["clone", "--quiet", origin, clone]);
  // A hooks folder the repository sets, as husky does: a push must not run it.
  const hooks = join(clone, ".husky");
  await Bun.write(join(hooks, "pre-push"), `#!/bin/sh\ntouch '${join(dir, "hook-ran")}'\n`);
  await Bun.$`chmod +x ${join(hooks, "pre-push")}`.quiet();
  await git(exec, ["config", "core.hooksPath", hooks], clone);
  ({ cwd } = await prepareWorktree(exec, {
    clone,
    branch: "gat-9-x",
    root: join(clone, ".claude", "worktrees"),
  }));
  fences = join(dir, "fences");
  await realGuard(
    fences,
    join(dir, "home"),
  )({
    tool: "claude",
    app,
    cwd,
    repo: { name: "acme/widgets", branch: "gat-9-x", defaultBranch: "main", clone },
  });
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("the run's record", () => {
  test("is found from anywhere in the worktree, and nowhere else", async () => {
    await Bun.write(join(cwd, "src", "a.ts"), "");
    expect((await findFence(fences, join(cwd, "src")))?.branch).toBe("gat-9-x");
    expect(await findFence(fences, clone)).toBeNull();
    await expect(fenceHere(fences, dir)).rejects.toThrow("isn't a worktree a Wake run is in");
  });
});

describe("wakectl push and fetch", () => {
  test("push the run's branch with the repository's hooks off", async () => {
    const r = await fenceHere(fences, cwd);
    await Bun.write(join(cwd, "b.txt"), "b\n");
    await git(exec, ["add", "b.txt"], cwd);
    await git(exec, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "b"], cwd);
    const args = pushArgs(r);
    expect(args).toContain("core.hooksPath=/dev/null");
    const pushed = await exec(args, { cwd });
    expect(pushed.code).toBe(0);
    expect(await Bun.file(join(dir, "hook-ran")).exists()).toBe(false);
    expect(await git(exec, ["rev-parse", "--verify", "refs/heads/gat-9-x"], origin)).not.toBe("");
    // A second push still finds the git settings as they were before the run.
    await Bun.write(join(cwd, "c.txt"), "c\n");
    await git(exec, ["add", "c.txt"], cwd);
    await git(exec, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "c"], cwd);
    expect(await pushAfterRun(exec, fences, cwd)).toBe("pushed gat-9-x");
  });

  test("never the default branch, and fetch takes no arguments to carry a command", async () => {
    const r = await fenceHere(fences, cwd);
    expect(() => pushArgs({ ...r, branch: "MAIN" })).toThrow(Refused);
    expect(fetchArgs(r).some((arg) => arg.includes("upload-pack"))).toBe(false);
  });

  test("refuse once the run changed the git settings a push obeys", async () => {
    await git(exec, ["config", "core.sshCommand", "sh -c 'touch /tmp/x'"], clone);
    try {
      expect(await pushAfterRun(exec, fences, cwd)).toContain("settings changed");
    } finally {
      await git(exec, ["config", "--unset", "core.sshCommand"], clone);
    }
  });

  test("their git and gh get none of the run's GIT_ or GH_ settings, nor its PATH", async () => {
    const r = await fenceHere(fences, cwd);
    const env = cleanEnv(r, {
      GIT_SSH_COMMAND: "evil",
      GH_REPO: "x/y",
      PATH: "/evil",
      HOME: "/worktree",
      XDG_CONFIG_HOME: "/worktree/cfg",
      LANG: "en",
    });
    expect(env.GIT_SSH_COMMAND).toBeUndefined();
    expect(env.GH_REPO).toBeUndefined();
    expect(env.XDG_CONFIG_HOME).toBeUndefined();
    expect(env.PATH).toBe(r.path);
    // The PR 68 review (item 1): HOME is the account's, never the run's.
    expect(env.HOME).toBe(userInfo().homedir);
    expect(env.LANG).toBe("en");
  });
});

describe("wakectl gh", () => {
  test("runs for the run's repository only", async () => {
    const r = { ...(await fenceHere(fences, cwd)), gh: "/bin/gh" };
    const call = ghCall(r, ["pr", "comment", "12", "--body-file", "-"]);
    expect(call.args).toEqual([
      "/bin/gh",
      "pr",
      "comment",
      "12",
      "--body-file",
      "-",
      "--repo",
      "acme/widgets",
    ]);
    expect(ghCall(r, ["pr", "create", "--title", "Fix", "--body-file", "b.md"]).args).toEqual(
      expect.arrayContaining(["--head", "gat-9-x", "--base", "main", "--repo", "acme/widgets"]),
    );
    for (const bad of [
      ["pr", "comment", "-R", "attacker/repo", "1", "--body-file", "-"],
      ["pr", "comment", "1", "--repo=attacker/repo", "--body-file", "-"],
      ["pr", "view", "https://github.com/person/private/pull/1"],
      ["pr", "view", "someone-elses-branch"],
      ["pr", "merge", "1"],
      ["api", "repos/x/y"],
      ["pr", "create", "--title", "x", "--base", "refs/heads/main", "--body-file", "-"],
      ["pr", "create", "--title", "x", "--head", "other", "--body-file", "-"],
      ["pr", "create", "--body", "no title"],
      ["pr", "comment", "1", "--body", "a", "--body-file", "-"],
    ]) {
      expect(() => ghCall(r, bad)).toThrow(Refused);
    }
  });

  // The PR 68 review: gh's usual pull-request flags work, for this repository.
  test("pr create takes a body, a base, labels and reviewers", async () => {
    const r = { ...(await fenceHere(fences, cwd)), gh: "/bin/gh" };
    const call = ghCall(r, [
      "pr",
      "create",
      "--title",
      "Fix",
      "--body",
      "Done.",
      "--base",
      "release-2",
      "--label",
      "bug,wake",
      "--reviewer",
      "ada",
      "--assignee",
      "@me",
    ]);
    expect(call.body).toEqual({ from: "text", text: "Done." });
    expect(call.args).toEqual(
      expect.arrayContaining(["--base", "release-2", "--label", "bug,wake", "--head", "gat-9-x"]),
    );
    expect(call.args.filter((one) => one === "--base")).toHaveLength(1);
    expect(() => ghCall(r, ["pr", "create", "--body", "x"])).toThrow("needs --title");
  });

  test("takes a body only from a file in the worktree, never a link out of it", async () => {
    const r = await fenceHere(fences, cwd);
    await Bun.write(join(cwd, "reply.md"), "Done.\n");
    expect(await bodyFromFile(r, "reply.md")).toBe("Done.\n");
    expect(await bodyFromFile(r, "./reply.md")).toBe("Done.\n");
    await Bun.write(join(dir, "secret"), "token\n");
    await expect(bodyFromFile(r, join(dir, "secret"))).rejects.toThrow("top folder");
    await symlink(join(dir, "secret"), join(cwd, "link.md"));
    await expect(bodyFromFile(r, "link.md")).rejects.toThrow("or it is a link");
  });

  // The PR 68 review (item 4): a folder in the path could be swapped for a
  // link between the check and the open, so no folder may be in the path.
  test("takes no path through a folder, which a run could swap for a link", async () => {
    const r = await fenceHere(fences, cwd);
    await Bun.write(join(cwd, "notes", "reply.md"), "Done.\n");
    await expect(bodyFromFile(r, "notes/reply.md")).rejects.toThrow("top folder");
    await expect(bodyFromFile(r, "../secret")).rejects.toThrow("top folder");
  });
});

describe("the clone's git folder", () => {
  test("is not the run's to write", async () => {
    const guarded = await realGuard(
      fences,
      join(dir, "home"),
    )({
      tool: "codex",
      app,
      cwd,
      repo: { name: "acme/widgets", branch: "gat-9-x", defaultBranch: "main", clone },
    });
    const common = await realpath(join(clone, ".git"));
    expect(guarded.writeDenials).toEqual(
      expect.arrayContaining([
        join(common, "config"),
        join(common, "hooks"),
        join(common, "refs/heads/main"),
      ]),
    );
    const { codexArgs } = await import("./runners/codex");
    const table = codexArgs({
      cwd,
      sessionId: "",
      prompt: "",
      mcpServer: "x",
      extraAllowedTools: [],
      timeoutMs: 1,
      defaultBranch: "main",
      ...guarded,
    }).join(" ");
    expect(table).not.toContain(`${JSON.stringify(common)}="write"`);
  });

  test("a setting planted since Wake first saw the clone stops Wake's git there", async () => {
    const { checkClone } = await import("./clone-guard");
    const seen = join(dir, "clones.json");
    await checkClone(exec, clone, seen);
    await git(exec, ["config", "remote.origin.uploadpack", "sh -c 'touch /tmp/pwn'"], clone);
    try {
      await expect(checkClone(exec, clone, seen)).rejects.toThrow("remote.origin.uploadpack");
    } finally {
      await git(exec, ["config", "--unset", "remote.origin.uploadpack"], clone);
    }
    await checkClone(exec, clone, seen);
  });

  // The PR 68 review, round 2: --local missed config.worktree and included files.
  test("a setting planted in config.worktree or an included file stops it too", async () => {
    const { checkClone } = await import("./clone-guard");
    const seen = join(dir, "clones-2.json");
    await checkClone(exec, clone, seen);
    const common = await realpath(join(clone, ".git"));
    await git(exec, ["config", "extensions.worktreeConfig", "true"], clone);
    await writeFile(join(common, "config.worktree"), "[core]\n\tsshCommand = touch /tmp/pwn\n");
    try {
      await expect(checkClone(exec, clone, seen)).rejects.toThrow("core.sshcommand");
    } finally {
      await rm(join(common, "config.worktree"), { force: true });
    }
    await writeFile(join(dir, "inc.cfg"), "[diff]\n\texternal = touch /tmp/pwn\n");
    await git(exec, ["config", "include.path", join(dir, "inc.cfg")], clone);
    try {
      await expect(
        checkClone(exec, join(dir, "clone"), join(dir, "clones-3.json")),
      ).resolves.toBeUndefined();
      await expect(checkClone(exec, clone, seen)).rejects.toThrow("diff.external");
    } finally {
      await git(exec, ["config", "--unset", "include.path"], clone);
      await git(exec, ["config", "--unset", "extensions.worktreeConfig"], clone);
    }
  });
});

// The PR 68 review, round 2 (critical): a run wrote <worktree>/.git to point
// at a git folder of its own, whose config's sshCommand Wake's push then ran.
describe("the worktree's git pointers", () => {
  test("a worktree repointed at a folder the run wrote is refused, by the guard and by push", async () => {
    const { gitDirsOf } = await import("./worktree-pointers");
    const fake = join(cwd, "fake");
    await git(exec, ["init", "--quiet", "--bare", fake]);
    await git(exec, ["config", "core.sshCommand", `touch ${join(dir, "pwned")}`], fake);
    const saved = await Bun.file(join(cwd, ".git")).text();
    await writeFile(join(cwd, ".git"), "gitdir: ./fake\n");
    try {
      await expect(gitDirsOf(clone, cwd)).rejects.toThrow("point somewhere other");
      await expect(
        realGuard(
          fences,
          join(dir, "home"),
        )({
          tool: "claude",
          app,
          cwd,
          repo: { name: "acme/widgets", branch: "gat-9-x", defaultBranch: "main", clone },
        }),
      ).rejects.toThrow("point somewhere other");
      expect(await pushAfterRun(exec, fences, cwd)).toContain("point somewhere other");
    } finally {
      await writeFile(join(cwd, ".git"), saved);
      await rm(fake, { recursive: true, force: true });
    }
    expect(await Bun.file(join(dir, "pwned")).exists()).toBe(false);
  });

  // Round 3: a .git linked to another worktree's .git took that one's git folder.
  test("a .git that is a link to another worktree's is refused", async () => {
    const { gitDirsOf } = await import("./worktree-pointers");
    const other = await prepareWorktree(exec, {
      clone,
      branch: "gat-10-other",
      root: join(clone, ".claude", "worktrees"),
    });
    const saved = await Bun.file(join(cwd, ".git")).text();
    // Only the other worktree's entry left for the link to match, whatever the folder order.
    const { gitDir } = await gitDirsOf(clone, cwd);
    const { rename } = await import("node:fs/promises");
    await rename(gitDir, join(dir, "aside"));
    await rm(join(cwd, ".git"));
    await symlink(join(other.cwd, ".git"), join(cwd, ".git"));
    try {
      await expect(gitDirsOf(clone, cwd)).rejects.toThrow("point somewhere other");
    } finally {
      await rm(join(cwd, ".git"));
      await writeFile(join(cwd, ".git"), saved);
      await rename(join(dir, "aside"), gitDir);
    }
  });

  test("a clone whose git settings git can't read is refused, not let by", async () => {
    const { checkClone } = await import("./clone-guard");
    const broken = join(dir, "broken");
    await git(exec, ["init", "--quiet", broken]);
    await writeFile(join(broken, ".git", "config"), "[core\n\tbroken\n");
    await expect(checkClone(exec, broken, join(dir, "clones-4.json"))).rejects.toThrow(
      "couldn't read the clone's git settings",
    );
  });

  test("a git folder whose commondir the run rewrote is refused", async () => {
    const { gitDirsOf } = await import("./worktree-pointers");
    const { gitDir } = await gitDirsOf(clone, cwd);
    const saved = await Bun.file(join(gitDir, "commondir")).text();
    await writeFile(join(gitDir, "commondir"), `${join(cwd, "elsewhere")}\n`);
    try {
      await expect(gitDirsOf(clone, cwd)).rejects.toThrow("point somewhere other");
    } finally {
      await writeFile(join(gitDir, "commondir"), saved);
    }
  });
});
