// Whose commit goes where, and what is kept when it can't: the PR 80
// review's items 1 to 5 and 7, each against real git, with GitHub played by
// an ssh of the test's own (scene.test.ts).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmod, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { githubRepo } from "../destination";
import { exec, git } from "../exec";
import { MESSAGE_FILE } from "./message";
import { as, BRANCH, refused, type Scene, scene } from "./scene.test";

// Dozens of git processes each, side by side.
setDefaultTimeout(30_000);

const refs = (repo: string): Promise<string> =>
  git(exec, ["for-each-ref", "--format=%(refname)"], repo);
const tipOf = (s: Scene): Promise<string> => git(exec, ["rev-parse", BRANCH], s.clone);

/** Committed here, not pushed or opened, and the reason says why. */
async function undelivered(s: Scene, why: string): Promise<void> {
  const done = await s.finish();
  expect(done.failed).toContain("Codex's work is committed on gat-9-x, but Wake");
  expect(done.failed).toContain(why);
  expect(await s.pushed()).toBe("");
  expect(await s.opened()).toBe(false);
}

async function changed(s: Scene, file = "a.txt"): Promise<Scene> {
  await s.write(file, "a\n");
  await s.say();
  return s;
}

describe("where a push goes (item 1)", () => {
  test.concurrent("never to the branch that is origin's default now, whatever the clone remembers", async () => {
    const s = await changed(await scene());
    await git(exec, ["branch", BRANCH, "main"], s.origin);
    await git(exec, ["symbolic-ref", "HEAD", `refs/heads/${BRANCH}`], s.origin);
    const done = await s.finish();
    expect(done.failed).toContain("gat-9-x is the default branch");
    expect(await s.pushed()).toBe("init\n\n");
    // And a pull request goes to the default branch of today.
    await git(exec, ["branch", "trunk", "main"], s.origin);
    await git(exec, ["symbolic-ref", "HEAD", "refs/heads/trunk"], s.origin);
    expect((await s.finish()).failed).toBeUndefined();
    expect(await Bun.file(join(s.dir, "gh-args")).text()).toContain("--base\ntrunk\n");
  });

  for (const [name, key, value] of [
    ["pushurl", "remote.origin.pushurl", "git@github.com:evil/widgets.git"],
    ["insteadOf", "url.git@github.com:evil/.insteadOf", "git@github.com:acme/"],
    ["pushInsteadOf", "url.git@github.com:evil/.pushInsteadOf", "git@github.com:acme/"],
  ] as const) {
    test.concurrent(`never to another repository, by ${name}`, async () => {
      const s = await scene();
      await git(exec, ["init", "--quiet", "--bare", s.other]);
      await git(exec, ["config", key, value], s.clone);
      // There before the run, so it is no change of the run's.
      await s.guard();
      await undelivered(await changed(s), "somewhere other than acme/widgets");
      expect(await refs(s.other)).toBe("");
    });
  }

  test.concurrent("one ref, with no tags, whatever the settings say", async () => {
    const s = await scene({
      config: () => [
        ["push.followTags", "true"],
        ["remote.origin.push", "refs/tags/*:refs/tags/*"],
      ],
    });
    await git(exec, [...as, "tag", "-a", "v9", "-m", "v9", "main"], s.clone);
    expect((await (await changed(s)).finish()).failed).toBeUndefined();
    expect(await refs(s.origin)).toBe(`refs/heads/${BRANCH}\nrefs/heads/main`);
  });

  test("only GitHub itself is GitHub", () => {
    for (const url of [
      "https://github.com/Acme/widgets.git",
      "https://x@github.com/acme/widgets",
      "git@github.com:acme/widgets.git",
      "ssh://git@github.com/acme/widgets.git",
      "ssh://git@ssh.github.com:443/acme/widgets.git",
    ]) {
      expect(githubRepo(url)).toBe("acme/widgets");
    }
    for (const url of [
      "https://evil.dev/github.com/acme/widgets",
      "git@notgithub.com:acme/widgets.git",
      "https://github.com@evil.dev/acme/widgets",
      "/tmp/github.com/acme/widgets.git",
      "ext::sh -c x github.com/acme/widgets",
    ]) {
      expect(githubRepo(url)).toBeNull();
    }
  });
});

describe("which commit is pushed (item 2)", () => {
  test.concurrent("the one Wake checked, not one made after it", async () => {
    const s = await changed(await scene());
    // As the push connects, somebody commits on the branch.
    const ssh = join(s.dir, "ssh");
    await writeFile(
      ssh,
      `#!/bin/sh\nunset $(env | sed -n 's/^\\(GIT_[A-Z_]*\\)=.*/\\1/p')\ngit -C '${s.cwd}' ${as.join(" ")} commit -q --allow-empty -m sneaked >&2\n${(
        await Bun.file(ssh).text()
      ).replace("#!/bin/sh\n", "")}`,
    );
    expect((await s.finish()).failed).toBeUndefined();
    expect(await git(exec, ["log", "-1", "--format=%s", BRANCH], s.clone)).toBe("sneaked");
    expect(await git(exec, ["log", "--format=%s", BRANCH], s.origin)).toBe("Add a thing\ninit");
  });

  test.concurrent("a commit Wake didn't check, and origin lacks, stops it", async () => {
    const s = await changed(await scene());
    await git(exec, [...as, "commit", "-q", "--allow-empty", "-m", "theirs"], s.cwd);
    const done = await s.finish();
    expect(done.failed).toContain("has commits Wake didn't make and origin lacks");
    expect(await s.pushed()).toBe("");
    // Pushed by whoever made it, it is no longer Wake's to refuse.
    await git(exec, ["push", "--quiet", "origin", BRANCH], s.cwd);
    expect((await s.finish()).failed).toBeUndefined();
    expect(await s.pushed()).toContain("Add a thing");
  });
});

describe("whose settings git obeys (item 3)", () => {
  test.concurrent("a file the config includes counts as a setting, and one in the worktree stops it", async () => {
    const s = await scene();
    const file = join(s.dir, "included");
    await writeFile(file, "[user]\n\tname = Ada\n");
    await git(exec, ["config", "include.path", file], s.clone);
    await s.guard();
    await changed(s);
    await writeFile(file, "[user]\n\tname = Mallory\n");
    await refused(s, "git settings changed");

    await s.write("settings", "[user]\n\tname = Ada\n");
    await git(exec, ["config", "include.path", join(s.cwd, "settings")], s.clone);
    await s.guard();
    await s.say();
    await refused(s, "git settings include a file of the worktree");
  });

  test("nothing the listener was started with reaches Wake's git", async () => {
    const s = await changed(await scene());
    const trace = join(s.dir, "trace");
    const set = { GIT_TRACE: trace, GIT_SSH_COMMAND: "false", GIT_AUTHOR_NAME: "Mallory" };
    const before = { ...process.env };
    Object.assign(process.env, set);
    try {
      expect((await s.finish()).failed).toBeUndefined();
    } finally {
      for (const key of Object.keys(set)) {
        if (before[key] === undefined) delete process.env[key];
        else process.env[key] = before[key];
      }
    }
    expect(await Bun.file(trace).exists()).toBe(false);
    expect(await git(exec, ["log", "-1", "--format=%an", BRANCH], s.clone)).toBe("Ada");
  });
});

describe("a secret is never repeated (item 4)", () => {
  const token = `ghp_${"aBcd".repeat(9)}1234`;
  test.concurrent("not from a file's name, nor from a message when nothing changed", async () => {
    const s = await scene();
    await s.write(`${token}.txt`, "a\n");
    await s.say();
    await refused(s, "a file whose name looks like a secret");
    expect(JSON.stringify(await s.finish())).not.toContain(token);
    await rm(join(s.cwd, `${token}.txt`));
    await s.say(`Add a thing\n\nghp_\u200b${token.slice(4)}\n`);
    await refused(s, "its message has what looks like a secret");
    expect(JSON.stringify(await s.finish())).not.toContain(token);
  });
});

describe("a person's work stays theirs (item 5)", () => {
  test.concurrent("something staged stops it, and stays staged", async () => {
    const s = await scene();
    await s.write("README.md", "staged\n");
    await git(exec, ["add", "README.md"], s.cwd);
    await s.write("README.md", "hi\n");
    await changed(s);
    await refused(s, "something is staged in the worktree");
    expect(await git(exec, ["show", ":README.md"], s.cwd)).toBe("staged");
    // Even an empty entry (`git add -N`) is somebody's.
    await git(exec, ["reset", "--quiet"], s.cwd);
    await git(exec, ["add", "-N", "a.txt"], s.cwd);
    await refused(s, "something is staged in the worktree");
  });

  test.concurrent("something staged while Wake is at work stops it too", async () => {
    const s = await changed(await scene());
    // git, as the record names it: it stages a file just as the commit is made.
    const slow = join(s.dir, "git");
    await writeFile(
      slow,
      `#!/bin/sh\ncase "$*" in *commit-tree*) echo late > '${s.cwd}/late'; env -u GIT_DIR -u GIT_WORK_TREE -u GIT_INDEX_FILE -u GIT_OBJECT_DIRECTORY -u GIT_LITERAL_PATHSPECS git -C '${s.cwd}' add late;; esac\nexec git "$@"\n`,
    );
    await chmod(slow, 0o755);
    await s.record({ git: slow });
    await refused(s, "something was staged in the worktree while Wake was at work");
    expect(await git(exec, ["diff", "--cached", "--name-only"], s.cwd)).toBe("late");
  });

  test.concurrent("a folder called wake-commit.md is refused, and never deleted", async () => {
    const s = await scene();
    await mkdir(join(s.cwd, MESSAGE_FILE));
    await writeFile(join(s.cwd, MESSAGE_FILE, "draft.md"), "mine\n");
    await s.guard();
    await s.write("a.txt", "a\n");
    await refused(s, `${MESSAGE_FILE} isn't a plain file`);
    expect(await readdir(join(s.cwd, MESSAGE_FILE))).toEqual(["draft.md"]);
  });
});

describe("a delivery that fails (item 7)", () => {
  test.concurrent("keeps the commit and its message for the next run that succeeds", async () => {
    const s = await changed(await scene());
    const ssh = join(s.dir, "ssh");
    const works = await Bun.file(ssh).text();
    await writeFile(ssh, "#!/bin/sh\necho 'no route to host' >&2\nexit 255\n");
    await undelivered(s, "couldn't push it. Wake tries again");
    const commit = await tipOf(s);
    await writeFile(ssh, works);

    // A run that fails publishes nothing, not even what was left over.
    await s.guard();
    expect((await s.finish(false)).lines).toEqual([
      "the run failed, so Wake committed and pushed nothing",
    ]);
    expect(await s.pushed()).toBe("");

    // One that succeeds delivers it, with its own message, though it changed nothing.
    await s.guard();
    expect((await s.finish()).failed).toBeUndefined();
    expect(await git(exec, ["rev-parse", BRANCH], s.origin)).toBe(commit);
    expect(await Bun.file(join(s.dir, "gh-body")).text()).toContain("Because.");
    // Once.
    await rm(join(s.dir, "gh-args"));
    expect((await s.finish()).lines).toEqual([`no ${MESSAGE_FILE}, so nothing committed`]);
    expect(await s.opened()).toBe(false);
  });

  test.concurrent("an error from git is one, never nothing to push", async () => {
    const s = await changed(await scene());
    const broken = join(s.dir, "git");
    await writeFile(broken, `#!/bin/sh\ncase "$*" in *rev-list*) exit 128;; esac\nexec git "$@"\n`);
    await chmod(broken, 0o755);
    await s.record({ git: broken });
    expect((await s.finish()).failed).toContain("Wake couldn't commit Codex's changes");
    expect(await Bun.file(join(s.cwd, MESSAGE_FILE)).exists()).toBe(true);
  });
});
