// A run's `wakectl` is the listener's own, whatever else is on the PATH. In
// the first real run (2026-12-03) the listener ran main while
// ~/.bun/bin/wakectl was 0.5.0, which has no `push`, so the agent's
// `wakectl push` failed. Wake writes two launchers, `wakectl` and `wake`,
// into a folder of its own beside the fence records, which no run may
// write, and puts that folder first on the run's PATH.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type HookCommand, selfCommand } from "./commands/hook";

function quoted(word: string): string {
  return `'${word.replaceAll("'", "'\\''")}'`;
}

/** A shell script that starts this Wake with whatever it is given. */
export function launcher(self: HookCommand): string {
  return `#!/bin/sh\nexec ${[self.command, ...self.args].map(quoted).join(" ")} "$@"\n`;
}

/** Writes the launchers into `dir` when they say anything else, and returns `dir`. */
export async function writeLaunchers(
  dir: string,
  self: HookCommand = selfCommand(),
): Promise<string> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const text = launcher(self);
  for (const name of ["wakectl", "wake"]) {
    const file = join(dir, name);
    if ((await readFile(file, "utf8").catch(() => "")) === text) continue;
    // Whole or not at all: a run starting now never finds half a launcher.
    const part = `${file}.${process.pid}.part`;
    await writeFile(part, text, { mode: 0o755 });
    await rename(part, file);
  }
  return dir;
}

/** `path` with `dir` first, and not again later. */
export function firstOnPath(dir: string, path: string | undefined): string {
  const rest = (path ?? "").split(":").filter((one) => one !== "" && one !== dir);
  return [dir, ...rest].join(":");
}

/**
 * What git obeys in an incident's run, Wake's own and the agent's: the
 * commits as they are, and never another shown in their place by a
 * refs/replace somebody left in the clone.
 */
export const EXACT_GIT: Readonly<Record<string, string>> = { GIT_NO_REPLACE_OBJECTS: "1" };

export function runGit(o: { incident?: unknown; check?: unknown }): Record<string, string> {
  return o.incident || o.check ? { ...EXACT_GIT } : {};
}

/** The environment a tool runs in: the listener's, its PATH led by Wake's launchers. */
export function runEnv(
  bin: string | undefined,
  more: Record<string, string> = {},
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv | undefined {
  if (!bin && Object.keys(more).length === 0) return undefined;
  return { ...env, ...more, ...(bin ? { PATH: firstOnPath(bin, env.PATH) } : {}) };
}
