// Whose commit it is, by whose settings, and what of a person's stays
// theirs: the PR 80 reviews' findings, each against real git (scene.test.ts).
// Where the commit goes is destination.test.ts.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmod, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { exec, git } from "../exec";
import { MESSAGE_FILE } from "./message";
import { as, BRANCH, changed, refused, scene, script } from "./scene.test";

// Dozens of git processes each, side by side.
setDefaultTimeout(30_000);

const NOTHING = `no ${MESSAGE_FILE} from this run, so nothing committed`;

describe("which commit is pushed (item 2)", () => {
  test.concurrent("the one Wake checked, not one made after it", async () => {
    const s = await changed(await scene());
    await s.during(
      "receive",
      `git -C '${s.cwd}' ${as.join(" ")} commit -q --allow-empty -m sneaked`,
    );
    expect((await s.finish()).failed).toBeUndefined();
    expect(await git(exec, ["log", "-1", "--format=%s", BRANCH], s.clone)).toBe("sneaked");
    expect(await git(exec, ["log", "--format=%s", BRANCH], s.origin)).toBe("Add a thing\ninit");
  });

  test.concurrent("a commit Wake didn't check, and origin lacks, stops it", async () => {
    const s = await changed(await scene());
    await git(exec, [...as, "commit", "-q", "--allow-empty", "-m", "theirs"], s.cwd);
    const done = await s.finish();
    expect(done.failed).toContain("has commits GitHub lacked");
    expect(await s.pushed()).toBe("");
    // Pushed by whoever made it, it is no longer Wake's to refuse.
    await git(exec, ["push", "--quiet", "origin", BRANCH], s.cwd);
    await s.guard();
    await s.say();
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

  test.concurrent("a setting that only looks like Wake's own counts too", async () => {
    const s = await changed(await scene());
    for (const [key, value] of [
      ["branch.other.wakeOther", "x"],
      ["branch.other.description", "one\nor.wakepushed\ntwo"],
    ] as const) {
      await git(exec, ["config", key, value], s.clone);
      await refused(s, "git settings changed");
      await git(exec, ["config", "--unset", key], s.clone);
    }
    await git(exec, ["config", "branch.other.wakePushed", "x"], s.clone);
    expect((await s.finish()).failed).toBeUndefined();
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
    await script(
      slow,
      `#!/bin/sh\ncase "$*" in *commit-tree*) echo late > '${s.cwd}/late'; env -u GIT_DIR -u GIT_WORK_TREE -u GIT_INDEX_FILE -u GIT_OBJECT_DIRECTORY -u GIT_LITERAL_PATHSPECS git -C '${s.cwd}' add late;; esac\nexec git "$@"\n`,
    );
    await s.record({ git: slow });
    await refused(s, "something was staged in the worktree while Wake was at work");
    expect(await git(exec, ["diff", "--cached", "--name-only"], s.cwd)).toBe("late");
  });

  test.concurrent("a folder called wake-commit.md is refused, and never deleted", async () => {
    const s = await scene();
    await mkdir(join(s.cwd, MESSAGE_FILE));
    await writeFile(join(s.cwd, MESSAGE_FILE, "draft.md"), "mine\n");
    await s.write("a.txt", "a\n");
    await refused(s, `${MESSAGE_FILE} isn't a plain file`);
    expect(await readdir(join(s.cwd, MESSAGE_FILE))).toEqual(["draft.md"]);
  });

  // The second PR 80 review, item 4: a Mac's disk opens it by either name.
  test.concurrent("a file the repository has under that name, however spelled, isn't touched", async () => {
    for (const name of ["Wake-Commit.md", MESSAGE_FILE]) {
      const s = await scene({ seed: (dir) => writeFile(join(dir, name), "ours\n") });
      await s.write(name, "a person's draft\n");
      await s.guard();
      expect(await Bun.file(join(s.cwd, name)).text()).toBe("a person's draft\n");
      await s.write("a.txt", "a\n");
      expect((await s.finish()).lines).toEqual([NOTHING]);
      // The run writes its message, over that file or beside it.
      await s.say();
      await refused(s, name === MESSAGE_FILE ? "of its own" : "isn't a plain file of just");
      expect(await readdir(s.cwd)).toContain(name);
    }
  });

  test.concurrent("a message from before the run stays, and commits nothing", async () => {
    const s = await changed(await scene());
    await s.guard();
    expect((await s.finish()).lines).toEqual([NOTHING]);
    expect(await Bun.file(join(s.cwd, MESSAGE_FILE)).text()).toContain("Because.");
    // The same words written again are this run's.
    await rm(join(s.cwd, MESSAGE_FILE));
    await s.say();
    expect((await s.finish()).failed).toBeUndefined();
    expect(await s.pushed()).toContain("Because.");
  });
});

describe("what the person's git ignores (the second review, item 6)", () => {
  test("stays out wherever they keep the list, and a list that can't be read stops it", async () => {
    const s = await scene();
    const xdg = join(s.dir, "xdg");
    await Bun.write(join(xdg, "git", "ignore"), "personal.txt\n");
    const guard = async (): Promise<void> => {
      process.env.XDG_CONFIG_HOME = xdg;
      await s.guard();
    };
    const before = process.env.XDG_CONFIG_HOME;
    try {
      await guard();
      await s.write("personal.txt", "mine\n");
      await changed(s);
      expect((await s.finish()).failed).toBeUndefined();
      // Or the settings there name another list.
      await Bun.write(join(xdg, "list"), "personal.txt\nprivate.txt\n");
      const named = `[core]\n\texcludesFile = ${join(xdg, "list")}\n`;
      await Bun.write(join(xdg, "git", "config"), named);
      await guard();
      await s.write("private.txt", "mine\n");
      await changed(s, "c.txt");
      expect((await s.finish()).failed).toBeUndefined();
    } finally {
      if (before === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = before;
    }
    expect(await s.files()).toBe(".gitignore\nREADME.md\na.txt\nc.txt\nold.txt");

    await git(exec, ["config", "core.excludesFile", join(s.dir, "gone")], s.clone);
    await s.guard();
    await changed(s, "b.txt");
    expect((await s.finish()).failed).toContain("git's core.excludesFile can't be read");
    expect(await s.files()).not.toContain("b.txt");
  });
});

describe("what can't be read isn't empty (the third review, item 4)", () => {
  test.concurrent("the clone's own ignore list, and git's word that a merge is under way", async () => {
    const s = await scene();
    const exclude = join(s.clone, ".git", "info", "exclude");
    await writeFile(exclude, "personal.txt\n");
    await s.write("personal.txt", "mine\n");
    await changed(s);
    await chmod(exclude, 0o000);
    await refused(s, "the clone's .git/info/exclude can't be read");
    await rm(exclude);
    // Nor a list that names itself, which git would only warn of.
    for (const name of [".gitignore", ".GITIGNORE"]) {
      const own = join(s.cwd, "notes", name);
      await Bun.write(own, "*\n");
      await chmod(own, 0o000);
      await refused(s, `notes/${name} can't be read`);
      await rm(join(s.cwd, "notes"), { recursive: true });
    }
    // Not there is empty, and then the file is one like any other.
    await rm(join(s.cwd, "personal.txt"));
    const gitDir = await git(exec, ["rev-parse", "--absolute-git-dir"], s.cwd);
    await mkdir(join(gitDir, "MERGE_HEAD"));
    await refused(s, "git or GitHub failed");
    await rm(join(gitDir, "MERGE_HEAD"), { recursive: true });
    expect((await s.finish()).failed).toBeUndefined();
  });
});

test.concurrent("a person's ignore list counts as it was read, whatever becomes of it", async () => {
  const s = await scene();
  const list = join(s.dir, "list");
  await writeFile(list, "personal.txt\n");
  await git(exec, ["config", "core.excludesFile", list], s.clone);
  await s.guard();
  const other = join(s.dir, "git");
  await script(
    other,
    `#!/bin/sh\ncase "$*" in *ls-files*) rm -f '${list}';; esac\nexec git "$@"\n`,
  );
  await s.record({ git: other });
  await s.write("personal.txt", "mine\n");
  await changed(s);
  expect((await s.finish()).failed).toBeUndefined();
  expect(await s.files()).toBe(".gitignore\nREADME.md\na.txt\nold.txt");
});

test.concurrent("a message written while Wake commits with another stays", async () => {
  const s = await changed(await scene());
  const other = join(s.dir, "git");
  const file = join(s.cwd, MESSAGE_FILE);
  await script(
    other,
    `#!/bin/sh\ncase "$*" in *commit-tree*) echo 'A new draft' > '${file}';; esac\nexec git "$@"\n`,
  );
  await s.record({ git: other });
  expect((await s.finish()).failed).toBeUndefined();
  expect(await s.pushed()).toContain("Add a thing");
  expect(await Bun.file(file).text()).toBe("A new draft\n");
});

test.concurrent("an error from git is one, never nothing to push", async () => {
  const s = await changed(await scene());
  const broken = join(s.dir, "git");
  await script(broken, `#!/bin/sh\ncase "$*" in *symbolic-ref*) exit 128;; esac\nexec git "$@"\n`);
  await s.record({ git: broken });
  expect((await s.finish()).failed).toContain("git or GitHub failed");
  expect(await Bun.file(join(s.cwd, MESSAGE_FILE)).exists()).toBe(true);
});
