// What the tests of a proof share: a version that broke, fixes of it in all
// sorts, and a sandbox that isn't one, for the machines without Codex.
import { join } from "node:path";
import { exec, git } from "../exec";
import { rememberDesk } from "../made";
import { clone, dir, paths, REPO, who } from "../test-incident";
import type { NamedTest } from "./named-test";
import { type Proved, type ProveOptions, proveTest } from "./prove";
import { HOLDS } from "./sandbox";
import type { Start } from "./spawn";

export const BROKEN = "export const save = (n: number): number => n;\n";
export const FIXED = "export const save = (n: number): number => n * 2;\n";
export const TEST = `import { expect, test } from "bun:test";
import { save } from "./save";
test("saves twice", () => expect(save(2)).toBe(4));
`;
export const named: NamedTest = { file: "src/save.test.ts", name: "saves twice" };

type Files = Record<string, string | null>;

/** A commit of these files on top of `on`, on a branch origin has; null takes one away. */
export async function made(on: string, branch: string, files: Files): Promise<string> {
  await git(exec, ["checkout", "-q", "--detach", on], clone);
  for (const [name, text] of Object.entries(files)) {
    if (text === null) await git(exec, ["rm", "-q", name], clone);
    else {
      await Bun.write(join(clone, name), text);
      await git(exec, ["add", "-f", name], clone);
    }
  }
  await git(exec, [...who, "commit", "-qm", branch], clone);
  const sha = await git(exec, ["rev-parse", "HEAD"], clone);
  await git(exec, ["push", "-qf", "origin", `${sha}:refs/heads/${branch}`], clone);
  await git(exec, ["checkout", "-q", "main"], clone);
  return sha;
}

export type Faked = { start: Start; ran: string[][] };

/** Runs what the sandbox would, without one; the probe is told that it held unless `open`. */
export function noSandbox(open = false, before?: (cmd: string[]) => void): Faked {
  const ran: string[][] = [];
  const start: Start = async (cmd, o) => {
    const inside = cmd.slice(cmd.indexOf("--") + 1);
    if (inside.includes("-e")) {
      const stdout = `${JSON.stringify({ ...HOLDS, network: open })}\n`;
      return { code: 0, timedOut: false, stdout, stderr: "", cut: false };
    }
    ran.push(cmd);
    before?.(cmd);
    const proc = Bun.spawn(inside, { cwd: o.cwd, env: o.env, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { code, timedOut: false, stdout, stderr, cut: false };
  };
  return { start, ran };
}

let ids = 0;

export async function prove(
  base: string,
  commit: string,
  over: Partial<ProveOptions> = {},
): Promise<Proved> {
  return await proveTest({
    exec,
    last: exec,
    clone,
    root: join(dir, "codex", "wake"),
    repo: REPO,
    newId: () => `${String(ids++).padStart(8, "0")}-aaaa-4333-8444-555555555555`,
    desks: paths.desks,
    base,
    commit,
    test: named,
    settings: [{ repo: REPO, folder: "", runner: "bun" }],
    home: paths.home,
    left: () => 30 * 60_000,
    say: () => {},
    start: noSandbox().start,
    // There on every machine that checks, and not on the one that runs these.
    which: (program) => (program === "codex" ? "/codex" : Bun.which(program)),
    ...over,
  });
}

/** Has Wake's home be there, as it is for a listener that paired. */
export const homeThere = async (): Promise<void> => await rememberDesk(paths.desks, "/nowhere");

/** Why there is no proof, for a test that expects one or the other. */
export const whyOf = (proved: Proved): string => ("none" in proved ? proved.none : "a proof");
