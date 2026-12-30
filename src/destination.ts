// Where a push goes, and the push. The clone's `origin` says one thing and
// git may do another (`pushurl`, `insteadOf`), and any of it can change
// between a look and a push. So Wake reads the settings once, checks they
// are the ones the run began with, and from then on git runs in a folder of
// Wake's own with that copy: the address is worked out from it, checked, and
// pushed to as an address, with no remote and no rewrite left that could
// lead it elsewhere (the PR 80 reviews).
import { join } from "node:path";
import { cleanEnv, cleanGit, type GitAt, type Spawned, spawn } from "./clean-git";
import { isBranch } from "./contract";
import { bareGit } from "./finish/private-git";
import { fileIfAny } from "./read-file";
import { type FenceRecord, heldSettings, type Setting } from "./run-fence";
import { Refused, SAFE_GIT } from "./run-tools";

/**
 * `owner/name` of an address on GitHub itself, in the forms git sends there
 * and no other. `git@github.com/owner/name`, with no colon, is a folder on
 * this machine to git, and what is before an `@` in an https address can
 * itself end the host's name (`https://elsewhere?@github.com/…`).
 */
export function githubRepo(url: string): string | null {
  const match = url.match(
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com(?::22)?\/|ssh:\/\/git@ssh\.github\.com:443\/)([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/,
  );
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : null;
}

/** Settings as a git config file. */
function configText(settings: readonly Setting[]): string {
  const quoted = (text: string): string =>
    `"${text.replace(/[\\"]/g, "\\$&").replaceAll("\n", "\\n").replaceAll("\t", "\\t")}"`;
  return settings
    .map(({ key, value }) => {
      const [first, last] = [key.indexOf("."), key.lastIndexOf(".")];
      const name = key.slice(first + 1, last).replace(/[\\"]/g, "\\$&");
      const section = first === last ? key.slice(0, first) : `${key.slice(0, first)} "${name}"`;
      return `[${section}]\n\t${key.slice(last + 1)}${value === null ? "" : ` = ${quoted(value)}`}\n`;
    })
    .join("");
}

/** What a copy leaves out: files already read into the listing, and what says how the clone itself is laid out. */
const LAYOUT = /^(include|includeif|extensions)\.|^core\.(bare|worktree|repositoryformatversion)$/i;
/** And what gives an address another meaning, once it is known. */
const LEADS = /^(url|remote|branch)\./i;

export type Destination = {
  /** GitHub's default branch, as it was when Wake asked. */
  defaultBranch: string;
  /** Pushes one commit to the run's branch, if it is still as Wake found it; `starting` just before it goes. */
  push: (commit: string, starting?: () => void) => Promise<void>;
  remove: () => Promise<void>;
};

/** The run's repository on GitHub, once origin is that and the run's branch may be pushed; or Refused. */
export async function openDestination(
  r: FenceRecord & Pick<GitAt, "signal">,
  wakeDir: string,
): Promise<Destination> {
  const settings = await heldSettings(r);
  const { gitDir, remove } = await bareGit(r, wakeDir, "push-");
  try {
    return await open(r, settings, gitDir, remove);
  } catch (error) {
    await remove();
    throw error;
  }
}

async function open(
  r: FenceRecord & Pick<GitAt, "signal">,
  settings: readonly Setting[],
  gitDir: string,
  remove: () => Promise<void>,
): Promise<Destination> {
  const config = join(gitDir, "config");
  const layout = await Bun.file(config).text();
  const kept = settings.filter((one) => !LAYOUT.test(one.key));
  // A shallow clone's history ends where this file says.
  const shallow = await fileIfAny(join(r.commonDir, "shallow"));
  if (shallow !== null) await Bun.write(join(gitDir, "shallow"), shallow);
  const env = {
    ...cleanEnv(r),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_DIR: gitDir,
    GIT_OBJECT_DIRECTORY: join(r.commonDir, "objects"),
  };
  const run = (args: string[]): Promise<Spawned> =>
    spawn([r.git, ...SAFE_GIT, ...args], { cwd: gitDir, env, signal: r.signal });
  const git = async (args: string[]): Promise<Spawned> => {
    const done = await run(args);
    if (done.code === 0) return done;
    // The cause comes first: git ends with advice.
    const why = done.stderr.trim().split("\n").slice(0, 4).join(" ");
    throw new Error(`git ${args[0]} failed: ${why || done.code}`);
  };

  await Bun.write(config, layout + configText(kept));
  let url = "";
  for (const which of [[], ["--push"]]) {
    // As git would use them, every rewrite applied; the last is where a push goes.
    const said = await git(["remote", "get-url", ...which, "--all", "origin"]);
    url = said.stdout.toString("utf8").trim();
    if (githubRepo(url) !== r.repo.toLowerCase()) {
      throw new Refused(
        `the clone's origin ${which.length ? "pushes" : "leads"} somewhere other than ${r.repo} on GitHub`,
      );
    }
  }
  await Bun.write(config, layout + configText(kept.filter((one) => !LEADS.test(one.key))));

  const ref = `refs/heads/${r.branch}`;
  const refs = (await git(["ls-remote", "--symref", url, "HEAD", ref])).stdout.toString("utf8");
  const defaultBranch = refs.match(/^ref: refs\/heads\/(\S+)\tHEAD$/m)?.[1];
  if (!isBranch(defaultBranch)) throw new Refused("GitHub doesn't say which branch is its default");
  // A Mac keeps `Main` and `main` in one file.
  if (defaultBranch.toLowerCase() === r.branch.toLowerCase()) {
    throw new Refused(`${r.branch} is the default branch; a run never pushes it`);
  }
  const row = refs.split("\n").find((line) => line.endsWith(`\t${ref}`));
  const there = row?.split("\t")[0] ?? "";

  /** By the commits' own parents; false too when the clone lacks one, which nothing here builds on. */
  const buildsOn = async (commit: string, on: string): Promise<boolean> =>
    (await run(["merge-base", "--is-ancestor", on, commit])).code === 0;

  const push: Destination["push"] = async (commit, starting) => {
    if (there === commit) return;
    // As the run found it, or left it: a fetch since then, this run's or
    // another's, doesn't make a branch that was deleted a new one.
    const known = r.remote ?? "";
    if (known && !there) throw new Refused(`${r.branch} was deleted on GitHub during the run`);
    // Moved on by somebody and taken in by the run is fine; moved back isn't.
    if (known !== there && !(known && (await buildsOn(there, known)))) {
      throw new Refused(`${r.branch} was changed on GitHub during the run`);
    }
    if (there && !(await buildsOn(commit, there))) {
      throw new Refused(`${r.branch} on GitHub has commits this one doesn't build on`);
    }
    r.signal?.throwIfAborted();
    starting?.();
    // The lease says what the branch must still be on GitHub: `there`, which
    // the commit builds on, or nothing. It lets nothing be overwritten; it
    // keeps a branch deleted a moment ago from coming back.
    // No tags, submodules or signing, whatever the settings say.
    const only = ["--no-recurse-submodules", "--no-follow-tags", "--no-signed"];
    await git(["push", ...only, `--force-with-lease=${ref}:${there}`, url, `${commit}:${ref}`]);
    // By address, git doesn't note this itself. The next fetch does, should it fail here.
    await cleanGit({ ...r, signal: undefined }, [
      "update-ref",
      `refs/remotes/origin/${r.branch}`,
      commit,
    ]).catch(() => {});
  };
  return { defaultBranch, push, remove };
}
