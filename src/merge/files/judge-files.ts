// Whether a pull request is nothing but a dependency update that stays in
// each dependency's major (the spec's "What Wake merges", updates). Nobody
// approved its commit, so Wake reads the change itself: what the app or the
// agent says of it counts for nothing. Pure: github-update.ts fetches it.
// Whatever isn't clearly such an update is a person's to look at.
import { bunLock, npmLock } from "./lockfiles";
import { type JsonObject, readObject } from "./read-json";
import { LISTS, step, type Verdict, worst } from "./versions";

/** One file the pull request changes, whole, on both sides. `isPlain`: no link and nothing that became executable. */
export type Changed = { path: string; before: string; after: string; isPlain: boolean };

/**
 * The files an update may change, and who reads each. Another lockfile is a
 * person's to look at until it has a reader of its own here.
 */
const READERS: Record<string, (before: string, after: string) => Verdict> = {
  "package.json": manifest,
  "package-lock.json": npmLock,
  "bun.lock": bunLock,
};
const nameOf = (path: string): string => path.split("/").at(-1) ?? "";

/** Whether an update may change this file at all. */
export const isUpdateFile = (path: string): boolean =>
  !path.split("/").includes("node_modules") && Object.hasOwn(READERS, nameOf(path));

type Listed = { value: string; from: number; to: number };

/** Each version that a manifest lists, in the order it has them. */
function versionsIn(root: JsonObject): Listed[] {
  const lists = LISTS.flatMap((name) => root.has.get(name) ?? []);
  return lists
    .flatMap((list) => (list.kind === "object" ? [...list.has.values()] : []))
    .flatMap((one) => (one.kind === "string" ? [one] : []))
    .sort((a, b) => a.from - b.from);
}

/** The text with nothing where a version stood. */
function without(text: string, versions: readonly Listed[]): string {
  let out = "";
  let at = 0;
  for (const { from, to } of versions) {
    // The quotes stay, so a version is a string on both sides.
    out += text.slice(at, from + 1);
    at = to - 1;
  }
  return out + text.slice(at);
}

/** Its very text is the same but for the versions it lists, and each of those is a step on at most. */
function manifest(before: string, after: string): Verdict {
  const [was, is] = [readObject(before), readObject(after)];
  if (!was || !is) return "diff";
  const [old, now] = [versionsIn(was), versionsIn(is)];
  if (old.length !== now.length || without(before, old) !== without(after, now)) return "diff";
  return worst(
    old.map((one, i) => {
      const other = now[i];
      // As it is written, too: a version needs no escape.
      const raw = other && after.slice(other.from, other.to);
      if (raw === before.slice(one.from, one.to)) return "ok";
      return other && raw === `"${other.value}"` ? step(one.value, other.value) : "diff";
    }),
  );
}

/** Null when Wake may merge it as an update; else what a person has to look at. */
export function judgeFiles(files: readonly Changed[]): "diff" | "major" | null {
  if (files.length === 0) return "diff";
  const found = worst(
    files.map(({ path, before, after, isPlain }) => {
      const read = isUpdateFile(path) && isPlain ? READERS[nameOf(path)] : undefined;
      return read ? read(before, after) : "diff";
    }),
  );
  return found === "ok" ? null : found;
}
