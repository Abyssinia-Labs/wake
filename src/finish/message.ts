// The commit message and pull request text a Codex run leaves for Wake. The
// words are the agent's, so they are only ever text: read from one plain
// file, passed on stdin or as one checked argument, bounded, with nothing
// hidden in them and nobody notified by them.
import { lstat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { cleanGit } from "../clean-git";
import { bodyFromFile } from "../commands/run-tools";
import { plainText } from "../contract";
import type { FenceRecord } from "../run-fence";
import { Refused } from "../run-tools";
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
  return `${[m.title, m.body, "Co-authored-by: Codex <noreply@openai.com>"].filter(Boolean).join("\n\n")}\n`;
}

export function pullText(m: Message, run: string): string {
  const by = `Written by Codex; committed and opened by Wake after run ${run}.`;
  return `${[m.body || m.title, by].join("\n\n")}\n`;
}

async function kindOf(cwd: string): Promise<"none" | "file" | "other"> {
  const found = await lstat(join(cwd, MESSAGE_FILE)).catch(() => null);
  return !found ? "none" : found.isFile() ? "file" : "other";
}

/** What the run asked Wake to commit with; null when it left no message. */
export async function messageOfRun(r: FenceRecord): Promise<Message | null> {
  const kind = await kindOf(r.cwd);
  if (kind === "none") return null;
  if (kind === "other") throw new Refused(`${MESSAGE_FILE} isn't a plain file`);
  const text = await bodyFromFile(r, MESSAGE_FILE);
  const message = readMessage(text);
  // Both as it was written and as it goes out: cleaning it can put a split token back together.
  if (message && secretsIn(`${text}\n${message.title}\n${message.body}`).length > 0) {
    throw new Refused("its message has what looks like a secret");
  }
  return message;
}

/**
 * Takes the message out of the worktree, before a run so an old one is never
 * committed with, and once Wake has it. Only a plain file, and not one the
 * repository itself has: a folder or a link of that name is a person's.
 */
export async function clearMessage(r: FenceRecord): Promise<void> {
  if ((await kindOf(r.cwd)) !== "file") return;
  // Relative to git's own start, so by its whole name in the index.
  const tracked = await cleanGit(r, [
    "ls-files",
    "--cached",
    "--",
    `:(top,literal)${MESSAGE_FILE}`,
  ]);
  if (tracked === "") await unlink(join(r.cwd, MESSAGE_FILE));
}
