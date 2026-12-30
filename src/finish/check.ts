// What Wake refuses to commit for a Codex run. It reads the staged change,
// never the worktree, so what is checked is what is committed, whatever
// still writes there. A refusal names what is wrong and leaves everything
// in the worktree: nothing is taken out to make the rest pass.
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

/** A path as a person reads it in a log line or on a ticket; never one that is itself a secret. */
export function shown(path: string): string {
  if (secretsIn(path).length > 0) return "a file whose name looks like a secret";
  const text = plain(path);
  return text.length > 80 ? `…${text.slice(-79)}` : text;
}

/** A name as a Mac's file system compares it: case and invisible characters don't count. */
export function folded(path: string): string {
  return path
    .normalize("NFC")
    .replace(/\p{Cf}/gu, "")
    .toLowerCase();
}

export function isGitName(name: string): boolean {
  return /^(\.git|git~1)[ .]*$/.test(folded(name));
}

/** The links of a tree by path, each with where it points. */
export type Links = ReadonlyMap<string, string>;

/**
 * Whether the link at `path` leads out of the worktree or into its git
 * folder, followed through every other link of the tree on the way: one
 * that stays inside may still pass through one that leaves (the PR 80
 * review, item 6). `links` is by folded path, as a Mac's disk finds them.
 */
function leaves(path: string, links: Links): boolean {
  const at = folded(path).split("/").slice(0, -1);
  const todo = [folded(path).split("/").at(-1) ?? ""];
  for (let hops = 0; todo.length > 0; ) {
    const part = todo.shift() ?? "";
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (at.length === 0) return true;
      at.pop();
      continue;
    }
    if (isGitName(part)) return true;
    at.push(folded(part));
    const target = links.get(at.join("/"));
    if (target === undefined) continue;
    // Going round in circles leads nowhere good either.
    if (++hops > 40 || target === "" || /^[/\\~]|\0/.test(target)) return true;
    at.pop();
    todo.unshift(...target.split("/"));
  }
  return false;
}

/** The links that leave in the staged tree, but for those that already did and weren't touched. */
export function checkLinks(changes: readonly Change[], before: Links, after: Links): string[] {
  const byFolded = (links: Links): Links => new Map([...links].map(([k, v]) => [folded(k), v]));
  const [old, now] = [byFolded(before), byFolded(after)];
  const touched = new Set(changes.map((one) => one.path));
  return [...after.keys()]
    .filter((path) => leaves(path, now))
    .filter((path) => touched.has(path) || !before.has(path) || !leaves(path, old))
    .map((path) => `${shown(path)} is a link out of the worktree`);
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
    } else if (after !== ABSENT && isSecretFile(path)) {
      wrong.push(`${name} is a file secrets are kept in`);
    }
    if (after !== ABSENT && secretsIn(path).length > 0) wrong.push(`it has ${name}`);
  }
  return wrong;
}

/**
 * What is wrong in the files: a secret the change adds. One that was already in a file the change touches is not the run's.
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
    const added = secretsIn(text(afterId)).find((one) => !known.has(one.value));
    if (added) wrong.push(`${name} has what looks like ${added.kind}`);
  }
  return wrong;
}
