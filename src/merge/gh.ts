// How Wake's own process asks GitHub, with the gh sign-in of the machine's
// owner, and how it reads an answer: whatever isn't in its one expected shape
// is no answer. No run gets here (fence.ts, run-tools.ts).
import { cleanEnv, lastLine, type Spawned, spawn } from "../clean-git";
import { isCommit, isRecord } from "../contract";

/** GitHub couldn't be asked, or gave no answer: nothing is known, so nothing is decided. */
export class NoAnswer extends Error {
  constructor(why: string) {
    super(why || "GitHub gave no answer");
    this.name = "NoAnswer";
  }
}

/** Runs gh with these arguments; null when it isn't installed. */
export type Gh = (args: string[]) => Promise<Spawned | null>;

export const ghIn =
  (cwd: string): Gh =>
  async (args) => {
    const gh = Bun.which("gh");
    if (!gh) return null;
    const xdg = process.env.XDG_CONFIG_HOME;
    const env = cleanEnv({ path: process.env.PATH ?? "/usr/bin:/bin", ...(xdg ? { xdg } : {}) });
    return await spawn([gh, ...args], { cwd, env });
  };

export const HOST = ["--hostname", "github.com"];

export function jsonOf(done: Spawned): unknown {
  try {
    return JSON.parse(done.stdout.toString("utf8"));
  } catch {
    return null;
  }
}

/** Thrown while an answer is read, and caught there: a part of GitHub's answer isn't there, or isn't what it should be. */
export class Unread extends Error {}

// Each reads one field in its one expected shape. A field that is missing is
// never a "none": only GitHub's own null is, where it means that.
export type Fields = Record<string, unknown>;
export function record(v: unknown): Fields {
  if (!isRecord(v)) throw new Unread();
  return v;
}
export function text(v: unknown): string {
  if (typeof v !== "string" || v === "") throw new Unread();
  return v;
}
export function flag(v: unknown): boolean {
  if (typeof v !== "boolean") throw new Unread();
  return v;
}
export function commitId(v: unknown): string {
  if (!isCommit(v)) throw new Unread();
  return v;
}
export function list(v: unknown): unknown[] {
  if (!Array.isArray(v)) throw new Unread();
  return v;
}
export function oneOf<T extends string>(known: readonly T[], v: unknown): T {
  const found = known.find((one) => one === v);
  if (!found) throw new Unread();
  return found;
}
export const orNull = <T>(v: unknown, read: (v: unknown) => T): T | null =>
  v === null ? null : read(v);

/** Asks once; whatever isn't an answer is a NoAnswer. */
export const askWith =
  (gh: Gh) =>
  async (args: string[]): Promise<Spawned> => {
    const done = await gh(["api", ...args]);
    if (!done) throw new NoAnswer("gh isn't installed");
    if (done.code !== 0) throw new NoAnswer(lastLine(done.stderr));
    return done;
  };

/** An answer with a part missing is none. */
export function reading<T>(of: () => T): T {
  try {
    return of();
  } catch (error) {
    if (!(error instanceof Unread)) throw error;
    throw new NoAnswer("GitHub's answer has a part missing that Wake goes by");
  }
}
