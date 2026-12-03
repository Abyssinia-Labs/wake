// Wake's own git in the person's clone (fetch, worktree add, tidy's fetch)
// runs outside every sandbox. A run that wrote the clone's .git/config
// could plant a setting that runs a command there, and in the person's own
// git too (the PR 68 review, item 2). So Wake reads the clone's settings
// that can run a command before it runs git there, and refuses when one has
// appeared or changed since it first saw the clone. Reading config runs
// nothing; the first sight is trusted, as the person's own clone.
import { readFile } from "node:fs/promises";
import { writeJson } from "./config";
import { Shareable } from "./errors";
import type { Exec } from "./exec";

/** Settings that make git run a program, or reach somewhere else, when it fetches, logs or diffs. */
const RISKY =
  /^(core\.(sshcommand|hookspath|fsmonitor|askpass|gitproxy|pager|editor|alternaterefscommand|attributesfile|worktree)|credential\..*|remote\..*\.(uploadpack|receivepack|proxy|vcs)|url\..*\.(insteadof|pushinsteadof)|protocol\..*|include\.path|includeif\..*|filter\..*|diff\.external|diff\..*\.(command|textconv)|merge\..*\.driver|gpg\..*|sequence\.editor|pager\..*|alias\..*)$/i;

/**
 * The clone's own settings (not the person's global ones) that can run a
 * command, as `key=value`: its config, its config.worktree and every file
 * either includes, which `git config --local` alone missed (the PR 68
 * review, round 2). With `gitDir`, a worktree's own config.worktree too.
 */
export async function riskySettings(run: Exec, clone: string, gitDir?: string): Promise<string[]> {
  const listed = await run(
    [
      "git",
      ...(gitDir ? ["--git-dir", gitDir] : []),
      "config",
      "--list",
      "--show-scope",
      "--includes",
      "--null",
    ],
    { cwd: clone },
  );
  // A config git can't read is one Wake can't vouch for (the PR 68 review, round 3).
  if (listed.code !== 0) {
    throw new Shareable(
      "Wake couldn't read the clone's git settings, so it won't run git in it. Try git config --list in the clone.",
    );
  }
  const parts = listed.stdout.split("\0");
  const found: string[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const scope = parts[i] ?? "";
    const entry = (parts[i + 1] ?? "").replace("\n", "=");
    // The person's own (system, global) are theirs; a command line's are Wake's.
    if (scope !== "local" && scope !== "worktree") continue;
    if (RISKY.test(entry.split("=")[0] ?? "")) found.push(entry);
  }
  return [...new Set(found)].sort();
}

async function known(file: string): Promise<Record<string, string[]>> {
  try {
    const raw: unknown = JSON.parse(await readFile(file, "utf8"));
    return typeof raw === "object" && raw !== null ? (raw as Record<string, string[]>) : {};
  } catch {
    return {};
  }
}

/** Refuses a clone whose risky settings changed since Wake first saw it; remembers a new one's. */
export async function checkClone(
  run: Exec,
  clone: string,
  file: string,
  gitDir?: string,
): Promise<void> {
  const now = await riskySettings(run, clone, gitDir);
  const all = await known(file);
  const before = all[clone];
  if (!Array.isArray(before)) {
    await writeJson(file, { ...all, [clone]: now });
    return;
  }
  const added = now.filter((entry) => !before.includes(entry));
  if (added.length > 0) {
    const keys = [...new Set(added.map((entry) => entry.split("=")[0]))].join(", ");
    throw new Shareable(
      `The clone's git settings gained ${keys} since Wake last ran there, so Wake won't run git in it. Look with git config --local --list in the clone; wakectl repos trust-clone <folder> accepts them.`,
    );
  }
}

/** Accepts a clone's settings as they are now (`wakectl repos trust-clone <folder>`). */
export async function trustClone(run: Exec, clone: string, file: string): Promise<string[]> {
  const now = await riskySettings(run, clone);
  await writeJson(file, { ...(await known(file)), [clone]: now });
  return now;
}
