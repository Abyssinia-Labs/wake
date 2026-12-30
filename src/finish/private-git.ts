// Git for a worktree whose contents nobody vouches for. After a Codex run
// Wake commits what the run changed, outside every sandbox, and the person's
// git settings meet the run's files there: a `.gitattributes` the run wrote
// can start any filter the person has set up. So Wake reads and stages the
// worktree through a git folder of its own: no hooks, no filters, no signing
// and none of the person's settings but a few that only say how files are
// read. It shares the clone's objects and nothing else. It sits in Wake's
// own folder, since a run may write the temporary one.
import { mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cleanEnv, cleanGit, lastLine, spawn } from "../clean-git";
import type { FenceRecord } from "../run-fence";
import { Refused, SAFE_GIT } from "../run-tools";

/** The settings of the person's that change how files are read and start nothing. */
const INERT = [
  "core.ignorecase",
  "core.precomposeunicode",
  "core.filemode",
  "core.autocrlf",
  "core.eol",
];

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

export async function openPrivateGit(r: FenceRecord, wakeDir: string): Promise<PrivateGit> {
  const dir = await mkdtemp(join(wakeDir, "commit-"));
  const remove = (): Promise<void> => rm(dir, { recursive: true, force: true });
  try {
    return await open(r, dir, remove);
  } catch (error) {
    await remove();
    throw error;
  }
}

async function open(r: FenceRecord, dir: string, remove: () => Promise<void>): Promise<PrivateGit> {
  // One read for all of them; the last value of a key is the one that counts.
  const listed = (await cleanGit(r, ["config", "--null", "--list"])) ?? "";
  const config = new Map(
    listed.split("\0").map((entry): [string, string] => {
      const at = entry.indexOf("\n");
      return at < 0 ? [entry, "true"] : [entry.slice(0, at), entry.slice(at + 1)];
    }),
  );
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
    const file =
      (await cleanGit(r, ["config", "--type=path", "--get", key])) ??
      join(cleanEnv(r).HOME ?? "", ".config", "git", name);
    lists.push("-c", `${key}=${file}`);
  }

  const gitDir = join(dir, "git");
  const index = join(dir, "index");
  const alone = {
    PATH: r.path,
    HOME: dir,
    LC_ALL: "C",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_NO_LAZY_FETCH: "1",
  };
  const format = (await cleanGit(r, ["rev-parse", "--show-object-format"])) ?? "sha1";
  const made = await spawn(
    [r.git, "init", "--quiet", "--bare", "--template=", `--object-format=${format}`, gitDir],
    { cwd: dir, env: alone },
  );
  if (made.code !== 0) throw new Error(`git init failed: ${lastLine(made.stderr)}`);
  for (const name of ["exclude", "attributes"]) {
    const text = await readFile(join(r.commonDir, "info", name), "utf8").catch(() => "");
    await Bun.write(join(gitDir, "info", name), text);
  }

  const env = {
    ...alone,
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
        ...(o.stdin === undefined ? {} : { stdin: o.stdin }),
      },
    );
    if (done.code !== 0) throw new Error(`git ${args[0]} failed: ${lastLine(done.stderr)}`);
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
