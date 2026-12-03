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
  /^(core\.(sshcommand|hookspath|fsmonitor|askpass|gitproxy|pager|editor)|credential\..*|remote\..*\.(uploadpack|receivepack|proxy)|url\..*\.(insteadof|pushinsteadof)|protocol\..*|include\.path|includeif\..*|filter\..*|diff\..*\.(command|textconv)|merge\..*\.driver|gpg\..*|sequence\.editor|pager\..*|alias\..*)$/i;

/** The clone's own settings (not the person's global ones) that can run a command, as `key=value`. */
export async function riskySettings(run: Exec, clone: string): Promise<string[]> {
  const listed = await run(["git", "config", "--local", "--null", "--list"], { cwd: clone });
  if (listed.code !== 0) return [];
  return listed.stdout
    .split("\0")
    .filter((entry) => entry !== "")
    .map((entry) => entry.replace("\n", "="))
    .filter((entry) => RISKY.test(entry.split("=")[0] ?? ""))
    .sort();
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
export async function checkClone(run: Exec, clone: string, file: string): Promise<void> {
  const now = await riskySettings(run, clone);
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
