// Git for a worktree whose contents nobody vouches for. After a Codex run
// Wake commits what the run changed, outside every sandbox, and the person's
// git settings meet the run's files there: a `.gitattributes` the run wrote
// can start any filter the person has set up. So Wake reads and stages the
// worktree through a git folder of its own: no hooks, no filters, no signing
// and none of the person's settings but a few that only say how files are
// read. It shares the clone's objects and nothing else. It sits in Wake's
// own folder, since a run may write the temporary one.
import { mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { cleanEnv, cleanGit, complaint, type GitAt, REAL_HISTORY, spawn } from "../clean-git";
import { fileIfAny } from "../read-file";
import type { FenceRecord, Setting } from "../run-fence";
import { Refused, SAFE_GIT } from "../run-tools";

/** The settings of the person's that change how files are read and start nothing. */
const INERT = [
  "core.ignorecase",
  "core.precomposeunicode",
  "core.filemode",
  "core.autocrlf",
  "core.eol",
];

/** A run's record while Wake finishes it: every git and gh started with it ends when the run is stopped. */
export type Run = FenceRecord & Pick<GitAt, "signal">;

export type PrivateGit = {
  /** Git in the private folder, on the worktree's files; throws when it fails. */
  git: (args: string[], o?: { stdin?: string; env?: Record<string, string> }) => Promise<Buffer>;
  /** Who the person is to git, and so who the commit is by. */
  person: { name: string | undefined; email: string | undefined };
  /** The private index, and the worktree's own as it was when it was copied. */
  index: string;
  before: Buffer;
  remove: () => Promise<void>;
};

type Bare = { dir: string; gitDir: string; remove: () => Promise<void> };

/** What git finds of its own when it starts: nothing of the person's. */
const alone = (r: GitAt, dir: string): Record<string, string> => ({
  PATH: r.path,
  HOME: dir,
  LC_ALL: "C",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_ATTR_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_NO_LAZY_FETCH: "1",
  ...REAL_HISTORY,
});

/** An empty git folder in Wake's own, in the clone's object format. */
export async function bareGit(r: GitAt, wakeDir: string, prefix: string): Promise<Bare> {
  const format = (await cleanGit(r, ["rev-parse", "--show-object-format"])) ?? "sha1";
  const dir = await mkdtemp(join(wakeDir, prefix));
  const remove = (): Promise<void> => rm(dir, { recursive: true, force: true });
  const gitDir = join(dir, "git");
  const made = await spawn(
    [r.git, "init", "--quiet", "--bare", "--template=", `--object-format=${format}`, gitDir],
    { cwd: dir, env: alone(r, dir), signal: r.signal },
  );
  if (made.code === 0) return { dir, gitDir, remove };
  await remove();
  throw new Error(`git init failed: ${complaint(made.stderr)}`);
}

/** `settings` are the clone's, as heldSettings found them. */
export async function openPrivateGit(
  r: Run,
  wakeDir: string,
  settings: readonly Setting[],
): Promise<PrivateGit> {
  const bare = await bareGit(r, wakeDir, "commit-");
  try {
    return await open(r, bare, settings);
  } catch (error) {
    await bare.remove();
    throw error;
  }
}

/**
 * The person's own ignore or attributes file, as their git finds it. A file
 * their ignore list names must never be published, so a list Wake can't find
 * or read stops the commit (the second PR 80 review, item 6).
 */
async function personsFile(
  r: Run,
  key: string,
  value: string | undefined,
  name: string,
): Promise<Buffer | string> {
  // Git's own reading of `~/` in a path.
  const read = ["config", "--type=path", "--get", "wake.path"];
  const set = value && (await cleanGit(r, ["-c", `wake.path=${value}`, ...read]));
  // Set to nothing, which is git's way to have none.
  if (set === "") return "";
  if (r.xdg && !isAbsolute(r.xdg)) throw new Refused("$XDG_CONFIG_HOME isn't a whole path");
  const file = set ?? join(r.xdg || join(cleanEnv(r).HOME ?? "", ".config"), "git", name);
  try {
    // Most people have none in the usual place; one they named should be there.
    const text = await fileIfAny(resolve(r.cwd, file));
    if (text === null && set !== undefined) throw new Error("it isn't there");
    return text ?? "";
  } catch {
    throw new Refused(`git's ${key} can't be read on this machine`);
  }
}

async function open(
  r: Run,
  { dir, gitDir, remove }: Bare,
  held: readonly Setting[],
): Promise<PrivateGit> {
  // The last value of a key is the one that counts.
  const config = new Map(held.map(({ key, value }) => [key, value ?? "true"]));
  const settings = INERT.flatMap((key) => {
    const value = config.get(key) ?? "";
    return /^[A-Za-z]+$/.test(value) ? ["-c", `${key}=${value}`] : [];
  });
  // Which files git ignores, and which go through a filter, is the person's to say too.
  const lists: string[] = [];
  for (const [key, name] of [
    ["core.excludesFile", "ignore"],
    ["core.attributesFile", "attributes"],
  ] as const) {
    // A copy: git reads what Wake read, whatever becomes of the file.
    const copy = join(dir, name);
    await Bun.write(copy, await personsFile(r, key, config.get(key.toLowerCase()), name));
    lists.push("-c", `${key}=${copy}`);
  }

  const index = join(dir, "index");
  for (const name of ["exclude", "attributes"]) {
    let text: Buffer | null;
    try {
      text = await fileIfAny(join(r.commonDir, "info", name));
    } catch {
      throw new Refused(`the clone's .git/info/${name} can't be read on this machine`);
    }
    await Bun.write(join(gitDir, "info", name), text ?? "");
  }

  const env = {
    ...alone(r, dir),
    GIT_DIR: gitDir,
    GIT_WORK_TREE: r.cwd,
    GIT_INDEX_FILE: index,
    GIT_OBJECT_DIRECTORY: join(r.commonDir, "objects"),
    GIT_LITERAL_PATHSPECS: "1",
  };
  const git: PrivateGit["git"] = async (args, o = {}) => {
    const done = await spawn(
      [
        r.git,
        ...SAFE_GIT,
        ...["-c", "core.protectHFS=true", "-c", "core.protectNTFS=true"],
        ...lists,
        ...settings,
        ...args,
      ],
      {
        cwd: r.cwd,
        env: { ...env, ...o.env },
        signal: r.signal,
        ...(o.stdin === undefined ? {} : { stdin: o.stdin }),
      },
    );
    if (done.code !== 0) throw new Error(`git ${args[0]} failed: ${complaint(done.stderr)}`);
    return done.stdout;
  };
  const before = await copyIndex(join(r.gitDir, "index"), index);
  const person = { name: config.get("user.name"), email: config.get("user.email") };
  return { git, person, index, before, remove };
}

/**
 * The index keeps its time: git rehashes a file as new as its index, so a
 * younger copy would miss a change made in the same second as the checkout.
 */
async function copyIndex(from: string, to: string): Promise<Buffer> {
  const { atime, mtime } = await stat(from);
  const index = await readFile(from);
  await writeFile(to, index);
  await utimes(to, atime, mtime);
  return index;
}

/**
 * Puts the private index in place of the worktree's own while `work` moves
 * the branch, under git's own lock, so `git status` there reads clean
 * afterwards. One that changed since it was copied is somebody staging: it
 * stays as it is, and nothing is committed (the PR 80 review, item 5).
 */
export async function withIndex(
  r: FenceRecord,
  p: PrivateGit,
  work: () => Promise<void>,
): Promise<void> {
  const real = join(r.gitDir, "index");
  const lock = `${real}.lock`;
  try {
    await writeFile(lock, await readFile(p.index), { flag: "wx" });
  } catch {
    throw new Refused("another git command is at work in the worktree");
  }
  try {
    if (!(await readFile(real)).equals(p.before)) {
      throw new Refused("something was staged in the worktree while Wake was at work");
    }
    await work();
    await rename(lock, real);
  } catch (error) {
    await rm(lock, { force: true });
    throw error;
  }
}
