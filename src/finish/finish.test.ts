// What Wake does with a Codex run's worktree, against real git: the run is
// played by writes to the worktree, and gh by a script that keeps what it
// was asked. Every program a planted setting could start writes `ran`.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmod, link, mkdir, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { exec, git } from "../exec";
import { MESSAGE_FILE } from "./message";
import { as, BRANCH, HOOKS, refused, scene } from "./scene.test";

// Dozens of git processes each, side by side.
setDefaultTimeout(30_000);

describe("a Codex run that changed files", () => {
  test.concurrent("ends committed, pushed and in a pull request, with the run's own words", async () => {
    const s = await scene();
    await s.write("src/new file.ts", "export {};\n");
    await s.write("README.md", "hello\n");
    await rm(join(s.cwd, "old.txt"));
    await s.write("node_modules/x/index.js", "ignored\n");
    await writeFile(join(s.clone, ".git", "info", "exclude"), "mine.txt\n");
    await s.write("mine.txt", "kept out by the clone\n");
    await s.say("# Greet people, thanks @octocat\r\n\nFor @acme/team and a@b.c.\n");
    const done = await s.finish();
    expect(done.failed).toBeUndefined();
    expect(done.lines).toEqual([
      ...[
        "committed 3 files on gat-9-x",
        "pushed gat-9-x",
        "opened the pull request: https://github.com/acme/widgets/pull/7",
      ],
    ]);
    expect(await s.files()).toBe(".gitignore\nREADME.md\nsrc/new file.ts");
    const title = "Greet people, thanks @\u200boctocat";
    expect(await s.pushed()).toBe(
      `${title}\n\nFor @\u200bacme/team and a@b.c.\n\nCo-authored-by: Codex <noreply@openai.com>\n\n`,
    );
    const args = (await Bun.file(join(s.dir, "gh-args")).text()).trim().split("\n");
    expect(args).toEqual([
      ...["pr", "create", "--title", title, "--head", BRANCH, "--base", "main"],
      ...["--body-file", "-", "--repo", "acme/widgets"],
    ]);
    const body = await Bun.file(join(s.dir, "gh-body")).text();
    expect(body).toContain("For @\u200bacme/team");
    expect(body).toContain("after run amber-heron");
    expect(await git(exec, ["log", "-1", "--format=%an <%ae>", BRANCH], s.clone)).toBe(
      "Ada <ada@example.com>",
    );
    // The worktree is clean, so the tidy can take it, and the message is gone.
    expect(await git(exec, ["status", "--porcelain"], s.cwd)).toBe("");
    expect(await Bun.file(join(s.cwd, MESSAGE_FILE)).exists()).toBe(false);
    expect(await s.left()).toEqual([]);

    // A follow-up goes into the pull request that is open.
    await writeFile(
      join(s.dir, "pulls.json"),
      JSON.stringify([
        { url: "https://github.com/acme/widgets/pull/7", state: "OPEN", isCrossRepository: false },
      ]),
    );
    await rm(join(s.dir, "gh-args"));
    await s.guard();
    await s.write("README.md", "hello again\n");
    await s.say();
    expect((await s.finish()).lines.at(-1)).toContain("already there");
    expect(await s.opened()).toBe(false);
    expect(await s.pushed()).toContain("Add a thing");
  });

  test.concurrent("without a message, or when the run failed, stays in the worktree", async () => {
    const s = await scene();
    await s.write("a.txt", "a\n");
    expect((await s.finish()).lines).toEqual([
      `no ${MESSAGE_FILE} from this run, so nothing committed`,
    ]);
    await s.say();
    expect((await s.finish(false)).failed).toBeUndefined();
    expect(await s.pushed()).toBe("");
    expect(await Bun.file(join(s.cwd, "a.txt")).text()).toBe("a\n");
  });

  test.concurrent("a push or a pull request that fails is said, and the commit is kept", async () => {
    const s = await scene();
    await s.write("a.txt", "a\n");
    await s.say();
    await writeFile(join(s.dir, "gh"), "#!/bin/sh\necho 'HTTP 401' >&2\nexit 1\n");
    const done = await s.finish();
    const commit = await git(exec, ["rev-parse", BRANCH], s.clone);
    expect(done.failed).toStartWith(
      `Wake pushed ${commit.slice(0, 10)} on ${BRANCH} but couldn't open its pull request: `,
    );
    expect(done.lines.at(-1)).toContain("HTTP 401");
    expect(done.failed).not.toContain("HTTP 401");
    expect(await s.pushed()).toContain("Add a thing");
  });
});

describe("nothing the run or the repository plants is run", () => {
  test.concurrent("hooks, signing, fsmonitor, a diff program: the commit is made without them", async () => {
    const s = await scene({
      config: (evil) => [
        ["core.fsmonitor", evil],
        ["commit.gpgSign", "true"],
        ["gpg.program", evil],
        ["diff.external", evil],
        ["push.recurseSubmodules", "on-demand"],
      ],
    });
    const hooks = join(s.clone, ".git", "hooks");
    for (const name of HOOKS) {
      await writeFile(join(hooks, name), `#!/bin/sh\n'${s.evil}' ${name} < /dev/null\n`);
      await chmod(join(hooks, name), 0o755);
    }
    await s.write("a.txt", "a\n");
    await s.say();
    expect((await s.finish()).failed).toBeUndefined();
    expect(await s.pushed()).toContain("Add a thing");
    expect(await s.ran()).toBe(false);
    // Plain git would have run them.
    await exec(["git", "commit", "--allow-empty", "--no-gpg-sign", "-m", "x"], { cwd: s.cwd });
    expect(await s.ran()).toContain("pre-commit");
  });

  test.concurrent("a planted attribute never starts a filter the person has", async () => {
    const config = (evil: string): [string, string][] => [
      ["filter.evil.clean", evil],
      ["filter.evil.process", evil],
    ];
    const planted = await scene({ config });
    await planted.write(".gitattributes", "* filter=evil\n");
    await planted.write("a.txt", "a\n");
    await planted.say();
    await refused(planted, ".gitattributes can make git run a program");

    // One the repository already has: its files are refused, the rest go.
    const own = await scene({
      seed: (dir) => writeFile(join(dir, ".gitattributes"), "*.bin filter=evil\n"),
      config,
    });
    await own.write("a.bin", "a\n");
    await own.say();
    await refused(own, "a.bin goes through a git filter");
    await rm(join(own.cwd, "a.bin"));
    await own.write("a.txt", "a\n");
    expect((await own.finish()).failed).toBeUndefined();
    expect(await own.ran()).toBe(false);
    // The PR 80 review, item 8: or one the clone keeps to itself.
    await writeFile(join(own.clone, ".git", "info", "attributes"), "*.dat filter=evil\n");
    await own.write("a.dat", "a\n");
    await own.say();
    expect((await own.finish()).failed).toContain("a.dat goes through a git filter");
    await own.write("b.bin", "b\n");
    await exec(["git", "add", "b.bin"], { cwd: own.cwd });
    expect(await own.ran()).toContain("evil.sh");
  });

  test.concurrent("git settings changed during the run stop it", async () => {
    const s = await scene();
    await s.write("a.txt", "a\n");
    await s.say();
    await git(exec, ["config", "core.fsmonitor", s.evil], s.clone);
    await refused(s, "git settings changed");
  });

  test.concurrent("a repository inside the worktree, with settings of its own", async () => {
    const s = await scene();
    const inner = join(s.cwd, "vendor", "lib");
    await git(exec, ["init", "--quiet", inner]);
    await git(exec, [...as, "commit", "-qm", "x", "--allow-empty"], inner);
    await git(exec, ["config", "core.fsmonitor", s.evil], inner);
    await s.say();
    await refused(s, "vendor/lib/.git is a git folder of its own");
  });

  test.concurrent("a repository planted where a submodule goes", async () => {
    const s = await scene({
      seed: async (dir) => {
        const id = "1".repeat(40);
        await git(exec, ["update-index", "--add", "--cacheinfo", `160000,${id},sub`], dir);
        await mkdir(join(dir, "sub"));
      },
    });
    await git(exec, ["init", "--quiet", join(s.cwd, "sub")]);
    await git(exec, ["config", "core.fsmonitor", s.evil], join(s.cwd, "sub"));
    await s.say();
    await refused(s, "sub/.git is a git folder of its own");
  });
});

describe("what is refused", () => {
  test.concurrent("workflow files, changed, added, removed or by another name", async () => {
    const s = await scene({
      seed: async (dir) => {
        await Bun.write(join(dir, ".github", "workflows", "ci.yml"), "on: push\n");
      },
    });
    await s.say();
    await s.write("a.txt", "a\n");
    const ci = ".github/workflows/ci.yml";
    await s.write(ci, "on: pull_request_target\n");
    await refused(s, `${ci} is a workflow file`);
    await rm(join(s.cwd, ci));
    await refused(s, `${ci} is a workflow file`);
    await s.write(ci, "on: push\n");
    await s.write(".github/actions/x/action.yml", "runs:\n");
    await refused(s, ".github/actions/x/action.yml is a workflow file");
  });

  test.concurrent("links that leave the worktree, and hard links", async () => {
    // `out` was there before the run; a new link through it leaves too (the PR 80 review, item 6).
    const s = await scene({ seed: (dir) => symlink("/etc", join(dir, "out")) });
    await s.say();
    const path = join(s.cwd, "link");
    for (const target of ["/etc/passwd", ".git/config", "out/passwd"]) {
      await symlink(target, path);
      await refused(s, "link is a link out of the worktree");
      await rm(path);
    }
    await writeFile(join(s.dir, "elsewhere"), "private\n");
    await link(join(s.dir, "elsewhere"), path);
    await refused(s, "link is a hard link");
    await rm(path);
    await symlink("README.md", path);
    expect((await s.finish()).failed).toBeUndefined();
  });

  test.concurrent("a secret the change adds, not one that was there", async () => {
    const token = (c: string): string => `ghp_${c}bcdEFGH1234567890ijklmnopqrstuvwx12`;
    const s = await scene({
      seed: async (dir) => {
        await writeFile(join(dir, "seen.txt"), token("a"));
        await writeFile(join(dir, ".env"), "A=1\n");
      },
    });
    await s.say();
    await s.write(".env.local", "A=1\n");
    await refused(s, ".env.local is a file secrets are kept in");
    await rm(join(s.cwd, ".env.local"));
    // The PR 80 review, item 8: one the repository has, changed; its example is fine.
    await s.write(".env", "A=2\n");
    await refused(s, ".env is a file secrets are kept in");
    await s.write(".env", "A=1\n");
    await s.write(".env.example", "A=\n");
    await s.write("seen.txt", `${token("a")}\nand ${token("z")}\n`);
    await refused(s, "seen.txt has what looks like a GitHub token");
    await s.write("seen.txt", `${token("a")}\nmore\n`);
    await s.say(`Add a thing\n\n${token("z")}\n`);
    await refused(s, "its message has what looks like a secret");
    await s.say();
    expect((await s.finish()).failed).toBeUndefined();
  });

  test.concurrent("a file too big to check, too many files, or a merge under way", async () => {
    const s = await scene();
    await s.say();
    await s.write("big.bin", "");
    await truncate(join(s.cwd, "big.bin"), 10 * 1024 * 1024 + 1);
    await refused(s, "big.bin is over 10 MB");
    await rm(join(s.cwd, "big.bin"));
    await Promise.all(Array.from({ length: 2_001 }, (_, i) => s.write(`many/${i}`, "")));
    await refused(s, "it changes 2001 files");
    await rm(join(s.cwd, "many"), { recursive: true });
    await s.write("a.txt", "a\n");
    const merge = await git(exec, ["rev-parse", "--git-path", "MERGE_HEAD"], s.cwd);
    await writeFile(merge, `${await git(exec, ["rev-parse", "HEAD"], s.cwd)}\n`);
    await refused(s, "a merge, cherry-pick or revert is under way");
  });

  test.concurrent("a message that is a link, and a worktree on another branch", async () => {
    const s = await scene();
    await s.write("a.txt", "a\n");
    await symlink("/etc/hosts", join(s.cwd, MESSAGE_FILE));
    await refused(s, `${MESSAGE_FILE} isn't a plain file`);
    await rm(join(s.cwd, MESSAGE_FILE));
    await s.say();
    await git(exec, ["checkout", "--quiet", "--detach"], s.cwd);
    await refused(s, "the worktree isn't on gat-9-x");
  });
});
