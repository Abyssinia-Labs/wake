// Where a push goes, for `wakectl push` and after a Codex run alike, against
// real git: GitHub is played by an ssh of the test's own (finish/scene.test.ts).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmod, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { githubRepo } from "./destination";
import { exec, git } from "./exec";
import {
  as,
  BRANCH,
  changed,
  commit,
  refs,
  type Scene,
  scene,
  undelivered,
  why,
} from "./finish/scene.test";
import { messageOf } from "./log";
import { repoFromRemote } from "./repos";

// Dozens of git processes each, side by side.
setDefaultTimeout(30_000);

describe("where a push goes", () => {
  test.concurrent("never to the branch that is origin's default now, whatever the clone remembers", async () => {
    const s = await changed(await scene());
    await git(exec, ["branch", BRANCH, "main"], s.origin);
    await git(exec, ["symbolic-ref", "HEAD", `refs/heads/${BRANCH}`], s.origin);
    await undelivered(s, "gat-9-x is the default branch");
    // And a pull request goes to the default branch of today.
    const other = await changed(await scene());
    await git(exec, ["branch", "trunk", "main"], other.origin);
    await git(exec, ["symbolic-ref", "HEAD", "refs/heads/trunk"], other.origin);
    expect((await other.finish()).failed).toBeUndefined();
    expect(await Bun.file(join(other.dir, "gh-args")).text()).toContain("--base\ntrunk\n");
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
      "https://github.com/acme/widgets",
      "git@github.com:acme/widgets.git",
      "ssh://git@github.com/acme/widgets.git",
      "ssh://git@github.com:22/acme/widgets.git",
      "ssh://git@ssh.github.com:443/acme/widgets.git",
    ]) {
      expect(githubRepo(url)).toBe("acme/widgets");
      // And a summons finds the clone that has it as its origin.
      expect(repoFromRemote(url)).toBe("acme/widgets");
    }
    for (const url of [
      "https://evil.dev/github.com/acme/widgets",
      "git@notgithub.com:acme/widgets.git",
      "https://github.com@evil.dev/acme/widgets",
      "/tmp/github.com/acme/widgets.git",
      // A folder on this machine to git, for want of the colon.
      "git@github.com/acme/widgets.git",
      "ssh://git@github.com:acme/widgets.git",
      "git://github.com/acme/widgets.git",
      // What git and a browser take for the host is before the `?`, `#` or `/`.
      "https://host.invalid?@github.com/acme/widgets.git",
      "https://host.invalid#@github.com/acme/widgets.git",
      "https://x@github.com/acme/widgets.git",
      "https://github.com:8443/acme/widgets.git",
      "https://github.com/acme/widgets.git?x",
      "https://github.com/acme/widgets/more",
      "ssh://me@github.com/acme/widgets.git",
      "ext::sh -c x github.com/acme/widgets",
    ]) {
      expect(githubRepo(url)).toBeNull();
    }
  });
});

describe("a destination that changes after Wake looked (the second review, item 2)", () => {
  test.concurrent("settings changed while Wake asks GitHub lead the push nowhere else", async () => {
    const s = await changed(await scene());
    await git(exec, ["init", "--quiet", "--bare", s.other]);
    const set = `git -C '${s.clone}' config`;
    const [evil, own] = ["git@github.com:evil/widgets.git", "git@github.com:acme/widgets.git"];
    await s.during(
      "upload",
      `${set} remote.origin.pushurl ${evil}; ${set} url.${evil}.insteadOf ${own}; ${set} url.${evil}.pushInsteadOf ${own}`,
    );
    expect((await s.finish()).failed).toBeUndefined();
    expect(await s.pushed()).toContain("Add a thing");
    expect(await refs(s.other)).toBe("");
  });

  test.concurrent("an address that is rewritten once isn't rewritten again", async () => {
    const s = await scene();
    await git(exec, ["init", "--quiet", "--bare", s.other]);
    for (const [key, value] of [
      ["remote.origin.url", "mine:widgets.git"],
      ["url.git@github.com:acme/.insteadOf", "mine:"],
      ["url.git@github.com:evil/.insteadOf", "git@github.com:acme/"],
    ] as const) {
      await git(exec, ["config", key, value], s.clone);
    }
    await s.guard();
    expect((await (await changed(s)).finish()).failed).toBeUndefined();
    expect(await s.pushed()).toContain("Add a thing");
    expect(await refs(s.other)).toBe("");
  });

  test.concurrent("a repository the clone moved to after a push failed gets nothing", async () => {
    const s = await changed(await scene());
    const ssh = join(s.dir, "ssh");
    const works = await Bun.file(ssh).text();
    await writeFile(ssh, "#!/bin/sh\necho 'no route to host' >&2\nexit 255\n");
    const done = await undelivered(s, "git or GitHub failed");
    expect(done.lines.at(-1)).toContain("no route to host");
    expect(done.failed).not.toContain("no route to host");
    await writeFile(ssh, works);

    // Not by the run that is there, nor by a later one of any tool, to the
    // same repository or another (the third review, item 1).
    await git(exec, ["init", "--quiet", "--bare", s.other]);
    const lacking = `${BRANCH} has a commit of an earlier run that never reached GitHub`;
    expect(await s.push().then(() => "pushed", messageOf)).toContain(lacking);
    for (const repo of ["acme/widgets", "acme/other"]) {
      await git(exec, ["remote", "set-url", "origin", `git@github.com:${repo}.git`], s.clone);
      for (const tool of ["codex", "claude"] as const) {
        expect(await s.guard(tool, repo).then(() => "ready", messageOf)).toContain(lacking);
      }
    }
    expect(await s.pushed()).toBe("");
    expect(await refs(s.other)).toBe("");
    expect(await s.opened()).toBe(false);
    expect((await readdir(s.wake)).sort()).toEqual(["bin", "fences"]);
  });
});

test.concurrent("settings that change back while Wake looks aren't used", async () => {
  const s = await changed(await scene());
  await git(exec, ["init", "--quiet", "--bare", s.other]);
  // The first git that lists the settings after the commit finds another
  // address; the next finds the old one again (the third review, item 5).
  const other = join(s.dir, "git");
  const set = `git -C '${s.clone}' config remote.origin.pushurl git@github.com:evil/widgets.git`;
  await writeFile(
    other,
    `#!/bin/sh\ncase "$*" in *--list*) if [ -f '${s.dir}/made' ] && [ ! -f '${s.dir}/once' ]; then touch '${s.dir}/once'; ${set}; git "$@"; git -C '${s.clone}' config --unset remote.origin.pushurl; exit; fi;; *commit-tree*) touch '${s.dir}/made';; esac\nexec git "$@"\n`,
  );
  await chmod(other, 0o755);
  await s.record({ git: other });
  await undelivered(s, "git settings changed");
  expect(await refs(s.other)).toBe("");
});

describe("history as it is (the third review, item 2)", () => {
  for (const how of ["a replacement", "a graft"]) {
    test.concurrent(`${how} in the clone overwrites nothing on GitHub`, async () => {
      const s = await scene();
      await s.guard("claude");
      await commit(s, "-m", "theirs");
      await s.push();
      await git(exec, ["reset", "-q", "--hard", "HEAD~1"], s.cwd);
      await commit(s, "-m", "mine");
      const [mine, theirs] = await Promise.all(
        [BRANCH, `origin/${BRANCH}`].map((one) => git(exec, ["rev-parse", one], s.clone)),
      );
      if (how === "a graft") {
        await writeFile(join(s.clone, ".git", "info", "grafts"), `${mine} ${theirs}\n`);
      } else {
        await git(exec, ["replace", "--graft", `${mine}`, `${theirs}`], s.clone);
      }
      // To plain git, one builds on the other.
      await git(exec, ["merge-base", "--is-ancestor", `${theirs}`, `${mine}`], s.clone);
      expect(await why(s.push())).toContain("has commits this one doesn't build on");
      expect(await s.pushed()).toBe("theirs\n\n");
    });
  }
});

describe("a branch that changed on GitHub meanwhile (the second review, item 7)", () => {
  /** A run whose branch is on GitHub already, with a commit of its own there. */
  async function followUp() {
    const s = await changed(await scene());
    expect((await s.finish()).failed).toBeUndefined();
    await rm(join(s.dir, "gh-args"));
    await s.guard();
    return await changed(s, "b.txt");
  }
  const ref = `refs/heads/${BRANCH}`;

  test.concurrent("deleted, it doesn't come back", async () => {
    const s = await followUp();
    await git(exec, ["update-ref", "-d", ref], s.origin);
    await undelivered(s, `${BRANCH} was deleted on GitHub`);
  });

  test.concurrent("nor when it was merged, and another run fetched since", async () => {
    const s = await followUp();
    await git(exec, ["update-ref", "refs/heads/main", ref], s.origin);
    await git(exec, ["update-ref", "-d", ref], s.origin);
    await git(exec, ["fetch", "--quiet", "--prune", "origin"], s.clone);
    await undelivered(s, `${BRANCH} was deleted on GitHub`);
  });

  test.concurrent("nor for wakectl push, after the run's own push", async () => {
    const s = await scene();
    await s.guard("claude");
    await commit(s, "-m", "one");
    await s.push();
    // Moved on by somebody, and taken in by the run, it is the run's to push again.
    const id = await git(
      exec,
      [...as, "commit-tree", "-p", ref, "-m", "two", `${ref}^{tree}`],
      s.origin,
    );
    await git(exec, ["update-ref", ref, id], s.origin);
    await commit(s, "-m", "three");
    expect(await why(s.push())).toContain("was changed on GitHub");
    await git(exec, ["fetch", "--quiet", "origin"], s.clone);
    await git(exec, [...as, "merge", "--quiet", "-m", "both", `origin/${BRANCH}`], s.cwd);
    await s.push();
    expect(await s.pushed()).toBe("both\n\n");
    await git(exec, ["update-ref", "-d", ref], s.origin);
    await git(exec, ["fetch", "--quiet", "--prune", "origin"], s.clone);
    expect(await why(s.push())).toContain("was deleted on GitHub");
    expect(await s.pushed()).toBe("");
  });

  test.concurrent("nor when it is deleted just as Wake pushes", async () => {
    const s = await followUp();
    await s.during("receive", `git --git-dir '${s.origin}' update-ref -d ${ref}`);
    const done = await s.finish();
    expect(done.failed).toContain("didn't push it");
    expect(await s.pushed()).toBe("");
    expect(await s.opened()).toBe(false);
  });

  test.concurrent("rewound, it isn't moved on again", async () => {
    const s = await followUp();
    await git(exec, ["update-ref", ref, "main"], s.origin);
    await undelivered(s, `${BRANCH} was changed on GitHub`);
  });

  test.concurrent("made by somebody else first, it isn't Wake's to add to", async () => {
    const s = await changed(await scene());
    await git(exec, ["branch", BRANCH, "main"], s.origin);
    await undelivered(s, `${BRANCH} was changed on GitHub`);
  });
});

test.concurrent("wakectl push takes the run's commits there, twice, but never rewrites it", async () => {
  const s = await scene({ config: (evil) => [["core.hooksPath", join(evil, "..", "hooks")]] });
  await Bun.write(join(s.dir, "hooks", "pre-push"), `#!/bin/sh\n'${s.evil}' < /dev/null\n`);
  await chmod(join(s.dir, "hooks", "pre-push"), 0o755);
  for (const name of ["one", "two"]) {
    await commit(s, "-m", name);
    await s.push();
    expect(await s.pushed()).toBe(`${name}\n\n`);
  }
  // Nothing new is nothing to do.
  await s.push();
  await commit(s, "--amend", "-m", "rewritten");
  expect(await why(s.push())).toContain("has commits this one doesn't build on");
  await git(exec, ["symbolic-ref", "HEAD", `refs/heads/${BRANCH}`], s.origin);
  expect(await why(s.push())).toContain("is the default branch");
  expect(await s.pushed()).toBe("two\n\n");
  expect(await s.ran()).toBe(false);
  expect(await readdir(s.wake)).not.toContain("push-");
});
