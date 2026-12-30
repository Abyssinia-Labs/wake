// What Wake refuses to commit for a Codex run. It reads the staged change,
// never the worktree, so what is checked is what is committed, whatever
// still writes there. A refusal names what is wrong and leaves everything
// in the worktree: nothing is taken out to make the rest pass.
import { posix } from "node:path";
import { plain } from "../log";
import { isSecretFile, secretsIn } from "./secrets";

export const LINK = "120000";
export const SUBMODULE = "160000";
const ABSENT = "000000";

export type Change = {
  path: string;
  /** Git's file modes: 000000 when the file isn't there on that side. */
  before: string;
  after: string;
  beforeId: string;
  afterId: string;
};

/** A path as a person reads it in a log line or on a ticket. */
export function shown(path: string): string {
  const text = plain(path);
  return text.length > 80 ? `…${text.slice(-79)}` : text;
}

/** A name as a Mac's file system compares it: case and invisible characters don't count. */
function folded(path: string): string {
  return path
    .normalize("NFC")
    .replace(/\p{Cf}/gu, "")
    .toLowerCase();
}

export function isGitName(name: string): boolean {
  return /^(\.git|git~1)[ .]*$/.test(folded(name));
}

/** Whether a link leads out of the worktree or into its git folder. */
export function linkLeaves(path: string, target: string): boolean {
  if (target === "" || /^[/\\~]|\0/.test(target)) return true;
  const parts = target.split("/").filter((part) => part !== "" && part !== ".");
  const ups = parts.findIndex((part) => part !== "..");
  const leading = ups < 0 ? parts.length : ups;
  // `..` after a name can climb out through another link, so only leading ones count as inside.
  if (parts.slice(leading).includes("..") || parts.some(isGitName)) return true;
  const folder = posix.dirname(path);
  return leading > (folder === "." ? 0 : folder.split("/").length);
}

/** What is wrong with the paths themselves, whatever is in the files. */
export function checkPaths(changes: readonly Change[]): string[] {
  const wrong: string[] = [];
  for (const { path, before, after } of changes) {
    const name = shown(path);
    const at = folded(path);
    if (/[\p{Cc}\p{Cf}]/u.test(path)) {
      wrong.push(`${name} has hidden characters in its name`);
    } else if (path.split("/").some(isGitName)) {
      wrong.push(`${name} is part of a git folder`);
    } else if (/^\.github(\/(workflows|actions)(\/|$)|$)/.test(at)) {
      wrong.push(`${name} is a workflow file`);
    } else if (/(^|\/)\.gitattributes$/.test(at)) {
      wrong.push(`${name} can make git run a program`);
    } else if (at === ".gitmodules" || before === SUBMODULE || after === SUBMODULE) {
      wrong.push(`${name} changes a submodule`);
    } else if (before === ABSENT && isSecretFile(path)) {
      wrong.push(`${name} is a file secrets are kept in`);
    }
    if (secretsIn(path).length > 0) wrong.push(`${name} has what looks like a secret in its name`);
  }
  return wrong;
}

/**
 * What is wrong in the files: a link that leaves, or a secret the change
 * adds. One that was already in a file the change touches is not the run's.
 */
export function checkContents(
  changes: readonly Change[],
  contents: ReadonlyMap<string, Buffer>,
): string[] {
  const wrong: string[] = [];
  const text = (id: string): string => contents.get(id)?.toString("latin1") ?? "";
  const known = new Set(
    changes
      .filter((one) => one.before !== ABSENT && one.before !== SUBMODULE)
      .flatMap((one) => secretsIn(text(one.beforeId)).map((found) => found.value)),
  );
  for (const { path, after, afterId } of changes) {
    if (after === ABSENT || after === SUBMODULE) continue;
    const name = shown(path);
    if (after === LINK && linkLeaves(path, contents.get(afterId)?.toString("utf8") ?? "")) {
      wrong.push(`${name} is a link out of the worktree`);
    }
    const added = secretsIn(text(afterId)).find((one) => !known.has(one.value));
    if (added) wrong.push(`${name} has what looks like ${added.kind}`);
  }
  return wrong;
}
