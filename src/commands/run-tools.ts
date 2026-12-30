// `wakectl push`, `wakectl fetch` and `wakectl gh …`: the only commands a
// run's agent may run outside its sandbox (fence.ts), each for the run's own
// repository and branch (run-tools.ts). They work only inside a worktree
// Wake fenced, and refuse when the run changed the git settings a push obeys.
import { constants, fstatSync } from "node:fs";
import { open } from "node:fs/promises";
import { userInfo } from "node:os";
import { join } from "node:path";
import { messageOf } from "../log";
import { configHash, type FenceRecord, fenceDir, findFence } from "../run-fence";
import { fetchArgs, ghCall, pushArgs, Refused } from "../run-tools";
import { pointersHold } from "../worktree-pointers";

const MAX_BODY = 64 * 1024;

/** The run this folder belongs to, or Refused. */
export async function fenceHere(
  dir: string = fenceDir(),
  from: string = process.cwd(),
): Promise<FenceRecord> {
  const record = await findFence(dir, from);
  if (!record) {
    throw new Refused(
      "This isn't a worktree a Wake run is in, so Wake's run tools don't work here.",
    );
  }
  return record;
}

/** The environment a run tool's git or gh gets: none of the run's GIT_* or GH_* choices. */
const UNCLEAN = /^(GIT_|GH_|GITHUB_|XDG_|BUN_|DYLD_|LD_|SSH_ASKPASS$|BROWSER$|PAGER$|HOME$)/;

export function cleanEnv(
  r: FenceRecord,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    // HOME and XDG_* choose which git and gh config is read, and a branch's
    // .env could once set them (the PR 68 review); DYLD_/LD_ what is loaded.
    if (value === undefined || UNCLEAN.test(key)) continue;
    out[key] = value;
  }
  out.HOME = userInfo().homedir;
  out.PATH = r.path;
  out.GIT_TERMINAL_PROMPT = "0";
  out.GH_PROMPT_DISABLED = "1";
  out.GH_NO_UPDATE_NOTIFIER = "1";
  return out;
}

async function unchanged(r: FenceRecord): Promise<void> {
  try {
    await pointersHold(r);
  } catch (error) {
    throw new Refused(messageOf(error));
  }
  if ((await configHash(r)) !== r.configHash) {
    throw new Refused(
      "The repository's git settings changed during the run, so Wake won't push or fetch with your sign-in. Look at .git/config in the clone.",
    );
  }
}

async function readCapped(handle: {
  read: (b: Uint8Array, o: number, l: number, p: null) => Promise<{ bytesRead: number }>;
}): Promise<string> {
  const buffer = new Uint8Array(MAX_BODY + 1);
  let length = 0;
  for (;;) {
    const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
    if (bytesRead === 0) break;
    length += bytesRead;
    if (length > MAX_BODY) throw new Refused("The body is over 64 KB.");
  }
  return new TextDecoder().decode(buffer.subarray(0, length));
}

/**
 * The body from a file in the worktree's top folder, named plainly. Checking
 * a path and then opening it races a run that swaps a folder in it for a
 * link to ~/.ssh (the PR 68 review, item 4). The worktree's own folder is
 * fixed (the run can't rename it), so a bare name opened there with
 * O_NOFOLLOW is that file, or nothing.
 */
export async function bodyFromFile(r: FenceRecord, path: string): Promise<string> {
  const name = path.startsWith("./") ? path.slice(2) : path;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
    throw new Refused("--body-file names a file in the worktree's top folder, as reply.md.");
  }
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    // O_NONBLOCK: opening a named pipe would otherwise wait for ever.
    handle = await open(
      join(r.cwd, name),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch {
    throw new Refused(`There is no file ${name} in the run's worktree, or it is a link.`);
  }
  try {
    const found = await handle.stat();
    if (!found.isFile()) throw new Refused(`${name} isn't a file.`);
    if (found.nlink > 1) throw new Refused(`${name} is a hard link to another file.`);
    return await readCapped(handle);
  } finally {
    await handle.close();
  }
}

/**
 * The body from stdin, when stdin is a pipe or a here-document. A file
 * redirected in (`< ~/.aws/credentials`) is opened by the shell outside the
 * sandbox, so a stdin that is a file still linked somewhere is refused; a
 * shell's here-document is a temporary file already unlinked, or a pipe.
 */
export async function bodyFromStdin(): Promise<string> {
  const stat = fstatSync(0);
  if (stat.isFile() && stat.nlink > 0) {
    throw new Refused(
      "The body comes through a pipe or a here-document, never a file redirected in.",
    );
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of Bun.stdin.stream()) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Refused("The body is over 64 KB.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function run(
  cmd: string[],
  r: FenceRecord,
  o: { cwd: string; stdin?: string },
): Promise<void> {
  const proc = Bun.spawn(cmd, {
    cwd: o.cwd,
    env: cleanEnv(r),
    stdin: o.stdin === undefined ? "ignore" : new Blob([o.stdin]),
    stdout: "inherit",
    stderr: "inherit",
  });
  const code = await proc.exited;
  if (code !== 0) process.exit(code);
}

export async function push(): Promise<void> {
  const r = await fenceHere();
  await unchanged(r);
  await run(pushArgs(r), r, { cwd: r.cwd });
}

export async function fetch(): Promise<void> {
  const r = await fenceHere();
  await unchanged(r);
  await run(fetchArgs(r), r, { cwd: r.cwd });
}

export async function gh(argv: readonly string[]): Promise<void> {
  const r = await fenceHere();
  const call = ghCall(r, argv);
  const body =
    call.body?.from === "stdin"
      ? await bodyFromStdin()
      : call.body?.from === "file"
        ? await bodyFromFile(r, call.body.path)
        : call.body?.from === "text"
          ? call.body.text
          : undefined;
  // Away from the worktree: gh needn't read the branch's git settings at all.
  await run(call.args, r, { cwd: fenceDir(), ...(body === undefined ? {} : { stdin: body }) });
}
