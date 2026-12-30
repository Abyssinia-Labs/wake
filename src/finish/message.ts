// The commit message and pull request text a Codex run leaves for Wake. The
// words are the agent's, so they are only ever text: read from one plain
// file, passed on stdin or as one checked argument, bounded, with nothing
// hidden in them and nobody notified by them.
import { lstat, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { bodyFromFile } from "../commands/run-tools";
import { plainText } from "../contract";
import type { FenceRecord } from "../run-fence";
import { Refused } from "../run-tools";
import { BY_CODEX } from "../undelivered";
import { folded } from "./check";
import type { PrivateGit } from "./private-git";
import { secretsIn } from "./secrets";

/** Where the run writes it: the worktree's top folder, the one place it can write in headless and herdr alike. */
export const MESSAGE_FILE = "wake-commit.md";

const MAX_TITLE = 100;
const MAX_BODY = 8_000;

export type Message = { title: string; body: string };

function cut(text: string, max: number): string {
  const all = [...text];
  return all.length > max ? `${all.slice(0, max - 1).join("")}…` : text;
}

/**
 * `@name` with a zero-width space after the @, which GitHub reads as no
 * mention: a run must not notify people. A code span would do too, but
 * whether the @ already is in one is a guess the text could be written to
 * fool. An @ written as an entity is an @ by the time GitHub looks.
 */
export function quiet(text: string): string {
  return (
    text
      .replace(/&(?:#0*64|#x0*40|commat)(?:;|(?![0-9a-z]))/gi, "@")
      .replace(/(?<![A-Za-z0-9])@(?=[A-Za-z0-9])/g, "@\u200b")
      // What GitHub would hide, the person reviewing sees.
      .replaceAll("<!--", "< !--")
  );
}

/** The file's text as a title and a body, or null when it has no words. */
export function readMessage(text: string): Message | null {
  const lines = plainText(text.replace(/\r\n?/g, "\n")).split("\n");
  const at = lines.findIndex((line) => /[\p{L}\p{N}]/u.test(line));
  if (at < 0) return null;
  const title = (lines[at] ?? "")
    .replace(/^[\s#>*-]+/, "")
    .replace(/\s+/g, " ")
    .trim();
  const body = lines
    .slice(at + 1)
    .join("\n")
    .trim();
  return { title: cut(quiet(title), MAX_TITLE), body: cut(quiet(body), MAX_BODY) };
}

/** Git takes trailers from the last paragraph alone, so none the agent wrote count as one. */
export function commitText(m: Message): string {
  return `${[m.title, m.body, BY_CODEX].filter(Boolean).join("\n\n")}\n`;
}

export function pullText(m: Message, run: string): string {
  const by = `Written by Codex; committed and opened by Wake after run ${run}.`;
  return `${[m.body || m.title, by].join("\n\n")}\n`;
}

/**
 * The names in the worktree's top folder that are the message file's. On a
 * Mac's disk `Wake-Commit.md` opens by that name too, and it is somebody's
 * (the second PR 80 review, item 4).
 */
async function namesOf(cwd: string): Promise<string[]> {
  return (await readdir(cwd)).filter((one) => folded(one) === MESSAGE_FILE).sort();
}

/**
 * What of that name is in the worktree, and when it was written; "" when
 * nothing is. Taken before the run too, so Wake can tell the run's message
 * from an older one or a person's without deleting either.
 */
export async function messageStamp(cwd: string): Promise<string> {
  const all = (await namesOf(cwd)).map(async (name) => {
    const { ino, size, mtimeMs } = await lstat(join(cwd, name));
    return [name, ino, size, mtimeMs].join(":");
  });
  return (await Promise.all(all)).join("/");
}

/** What the run asked Wake to commit with, and the file that was; null when it left no message. */
export async function messageOfRun(
  r: FenceRecord,
): Promise<{ message: Message; stamp: string } | null> {
  const stamp = await messageStamp(r.cwd);
  // None, or one that was there before the run and is as it was.
  if (stamp === (r.message ?? "")) return null;
  const names = await namesOf(r.cwd);
  if (names.length === 0) return null;
  const found = await lstat(join(r.cwd, MESSAGE_FILE)).catch(() => null);
  if (names.join() !== MESSAGE_FILE || !found?.isFile()) {
    throw new Refused(`${MESSAGE_FILE} isn't a plain file of just that name`);
  }
  const text = await bodyFromFile(r, MESSAGE_FILE);
  const message = readMessage(text);
  // Both as it was written and as it goes out: cleaning it can put a split token back together.
  if (message && secretsIn(`${text}\n${message.title}\n${message.body}`).length > 0) {
    throw new Refused("its message has what looks like a secret");
  }
  return message && { message, stamp };
}

/** Refuses when the repository has a file of that name itself, however it is spelled. */
export async function notTheRepositorys(p: PrivateGit): Promise<void> {
  const tracked = (await p.git(["ls-files", "-z"])).toString("utf8").split("\0");
  if (tracked.some((one) => folded(one) === MESSAGE_FILE)) {
    throw new Refused(`the repository has a ${MESSAGE_FILE} of its own`);
  }
}

/** Takes the message Wake used out of the worktree; one written since is somebody's, and stays. */
export async function clearMessage(r: FenceRecord, stamp: string): Promise<void> {
  if ((await messageStamp(r.cwd)) === stamp) await unlink(join(r.cwd, MESSAGE_FILE));
}
