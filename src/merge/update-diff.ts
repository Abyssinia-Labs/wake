// Whether a pull request is nothing but a dependency update that stays in
// each dependency's major (the spec's "What Wake merges", updates). Nobody
// approved its commit, so Wake reads the change itself: what the app or the
// agent says of it counts for nothing. Pure: github-update.ts fetches it.
// Whatever isn't clearly such an update is a person's to look at.
import { isRecord } from "../contract";

/** One file the pull request changes, whole, on both sides. */
export type Changed = { path: string; before: string; after: string };

const LOCKFILES = new Set([
  "bun.lock",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
]);
const nameOf = (path: string): string => path.split("/").at(-1) ?? "";
const isManifest = (path: string): boolean => nameOf(path) === "package.json";

/** Whether an update may change this file at all. */
export const isUpdateFile = (path: string): boolean =>
  !path.split("/").includes("node_modules") && (isManifest(path) || LOCKFILES.has(nameOf(path)));

const LISTS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

type Version = { operator: string; parts: [number, number, number] };

/** `1.2.3`, `^1.2.3` or `~1.2.3`; null for a tag, a range, a prerelease, an address or an alias. */
function versionOf(v: unknown): Version | null {
  if (typeof v !== "string") return null;
  const found = v.match(/^([\^~]?)(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/);
  if (!found) return null;
  const [, operator = "", major, minor, patch] = found;
  return { operator, parts: [Number(major), Number(minor), Number(patch)] };
}

/** Of one version: the same, a step up without a promise broken, or something a person decides. */
function step(before: unknown, after: unknown): "same" | "safe" | "major" | "diff" {
  if (before === after) return "same";
  const [from, to] = [versionOf(before), versionOf(after)];
  if (!from || !to || from.operator !== to.operator) return "diff";
  const [a, b] = [from.parts, to.parts];
  const at = a.findIndex((one, i) => one !== b[i]);
  if (at < 0 || (b[at] ?? 0) < (a[at] ?? 0)) return "diff";
  // Semver's promise begins at the first number that isn't 0: 0.4 → 0.5 may break, and so may 0.0.4 → 0.0.5.
  const promised = a.findIndex((one) => one !== 0);
  return promised < 0 || at <= promised ? "major" : "safe";
}

function parsed(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

const sameKeys = (a: object, b: object): boolean =>
  Bun.deepEquals(Object.keys(a).sort(), Object.keys(b).sort());

type Verdict = "ok" | "major" | "diff";

function manifest({ before, after }: Changed): Verdict {
  const [was, is] = [parsed(before), parsed(after)];
  // Scripts, trusted dependencies, overrides or one key more: not versions alone.
  if (!was || !is || !sameKeys(was, is)) return "diff";
  let found: Verdict = "ok";
  for (const key of Object.keys(was)) {
    const [a, b] = [was[key], is[key]];
    if (Bun.deepEquals(a, b, true)) continue;
    if (!LISTS.includes(key) || !isRecord(a) || !isRecord(b) || !sameKeys(a, b)) return "diff";
    for (const name of Object.keys(a)) {
      const how = step(a[name], b[name]);
      if (how === "diff") return "diff";
      if (how === "major") found = "major";
    }
  }
  return found;
}

/** Where a lockfile may say that a package comes from: npm's own registry. */
const REGISTRY = /https:\/\/registry\.(?:npmjs\.org|yarnpkg\.com)\//g;
/** Any other address, a repository or a folder. */
const ELSEWHERE = /:\/\/|\b(?:git|github|gitlab|bitbucket|gist|file|link|portal|patch|exec):/i;

/** The lines it didn't have before may name nothing from outside the registry. */
function lockfile({ before, after }: Changed): Verdict {
  const had = new Set(before.split("\n"));
  const strange = after
    .split("\n")
    .some((line) => !had.has(line) && ELSEWHERE.test(line.replace(REGISTRY, "")));
  return strange ? "diff" : "ok";
}

/** Null when Wake may merge it as an update; else what a person has to look at. */
export function judgeDiff(files: readonly Changed[]): "diff" | "major" | null {
  if (files.length === 0 || files.some((one) => !isUpdateFile(one.path))) return "diff";
  const found = files.map((one) => (isManifest(one.path) ? manifest(one) : lockfile(one)));
  if (found.includes("diff")) return "diff";
  return found.includes("major") ? "major" : null;
}
