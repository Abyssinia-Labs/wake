// Git for a worktree whose contents nobody vouches for. After a Codex run
// Wake commits what the run changed, outside every sandbox, and the person's
// git settings meet the run's files there: a `.gitattributes` the run wrote
// can start any filter the person has set up. So Wake reads and stages the
// worktree through a git folder of its own: no hooks, no filters, no signing
// and none of the person's settings but a few that only say how files are
// read. It shares the clone's objects and nothing else. It sits in Wake's
// own folder, since a run may write the temporary one.
import { copyFile, mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cleanEnv } from "../commands/run-tools";
import type { FenceRecord } from "../run-fence";
import { SAFE_GIT } from "../run-tools";

/** Long enough for a big repository or a slow network; a hung command never holds a run's place. */
const TIMEOUT_MS = 3 * 60_000;

export type Spawned = { code: number; stdout: Buffer; stderr: string };

/** A command with an environment of its own and, for text from an agent, its stdin. */
export async function spawn(
  cmd: string[],
  o: { cwd: string; env: Record<string, string>; stdin?: string },
): Promise<Spawned> {
  const proc = Bun.spawn(cmd, {
    cwd: o.cwd,
    env: o.env,
    stdin: o.stdin === undefined ? "ignore" : new Blob([o.stdin]),
    stdout: "pipe",
    stderr: "pipe",
    timeout: TIMEOUT_MS,
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout: Buffer.from(stdout), stderr };
}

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
  /** Git in the worktree's real git folder, hooks off, never reading the worktree; null when it fails. */
  real: (args: string[]) => Promise<string | null>;
  /** Who the person is to git, and so who the commit is by. */
  person: { name: string | undefined; email: string | undefined };
  /** The private index: the worktree's own, copied. */
  index: string;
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
  const real = async (args: string[]): Promise<string | null> => {
    const done = await spawn([r.git, ...SAFE_GIT, "--git-dir", r.gitDir, ...args], {
      cwd: dir,
      env: cleanEnv(r),
    });
    return done.code === 0 ? done.stdout.toString("utf8").trim() : null;
  };
  // One read for all of them; the last value of a key is the one that counts.
  const listed = (await real(["config", "--null", "--list"])) ?? "";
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
  const ignore =
    (await real(["config", "--type=path", "--get", "core.excludesFile"])) ??
    join(cleanEnv(r).HOME ?? "", ".config", "git", "ignore");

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
  const format = (await real(["rev-parse", "--show-object-format"])) ?? "sha1";
  const made = await spawn(
    [r.git, "init", "--quiet", "--bare", "--template=", `--object-format=${format}`, gitDir],
    { cwd: dir, env: alone },
  );
  if (made.code !== 0) throw new Error(`git init failed: ${lastLine(made.stderr)}`);
  // What the clone keeps out of git, Wake keeps out too.
  const exclude = await readFile(join(r.commonDir, "info", "exclude"), "utf8").catch(() => "");
  await Bun.write(join(gitDir, "info", "exclude"), exclude);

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
        ...["-c", `core.excludesFile=${ignore}`],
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
  await copyIndex(join(r.gitDir, "index"), index);
  const person = { name: config.get("user.name"), email: config.get("user.email") };
  return { git, real, person, index, remove };
}

/**
 * The index keeps its time: git rehashes a file as new as its index, so a
 * younger copy would miss a change made in the same second as the checkout.
 */
async function copyIndex(from: string, to: string): Promise<void> {
  const { atime, mtime } = await stat(from);
  await copyFile(from, to);
  await utimes(to, atime, mtime);
}

export function lastLine(text: string): string {
  return text.trim().split("\n").at(-1) ?? "";
}

/**
 * Puts `index` in place of the worktree's own while `work` moves the branch,
 * under git's own lock, so `git status` there reads clean afterwards.
 */
export async function withIndex(
  r: FenceRecord,
  index: string,
  work: () => Promise<void>,
): Promise<void> {
  const lock = join(r.gitDir, "index.lock");
  await writeFile(lock, await readFile(index), { flag: "wx" });
  try {
    await work();
    await rename(lock, join(r.gitDir, "index"));
  } catch (error) {
    await rm(lock, { force: true });
    throw error;
  }
}
