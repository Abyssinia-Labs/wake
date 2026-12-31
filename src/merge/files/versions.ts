// The steps between two versions that a dependency update may make, in a
// manifest and for a direct dependency in a lockfile alike.
import { type JsonObject, same, stringOf } from "./read-json";

/** What was found of a file: the worst of its parts. */
export type Verdict = "ok" | "major" | "diff";
export const worst = (found: Iterable<Verdict>): Verdict => {
  const all = new Set(found);
  return all.has("diff") ? "diff" : all.has("major") ? "major" : "ok";
};

/** Where a manifest, or a lockfile's copy of one, lists what it depends on. */
export const LISTS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];

/** One range that a manifest has, after the change, in one of LISTS. */
export type Range = { list: string; name: string; range: string };

type Version = { operator: string; parts: [number, number, number] };

/** `1.2.3`, `^1.2.3` or `~1.2.3`; null for a tag, a range, a prerelease, an address or an alias. */
function versionOf(v: string | null): Version | null {
  const found = v?.match(/^([\^~]?)(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/);
  if (!found) return null;
  const [, operator = "", major, minor, patch] = found;
  return { operator, parts: [Number(major), Number(minor), Number(patch)] };
}

/** Of one version: the same or a step up without a promise broken, a new major, or something a person decides. */
export function step(before: string | null, after: string | null): Verdict {
  if (before === null || after === null) return "diff";
  if (before === after) return "ok";
  const [from, to] = [versionOf(before), versionOf(after)];
  if (!from || !to || from.operator !== to.operator) return "diff";
  const [a, b] = [from.parts, to.parts];
  const at = a.findIndex((one, i) => one !== b[i]);
  if (at < 0 || (b[at] ?? 0) < (a[at] ?? 0)) return "diff";
  // Semver's promise begins at the first number that isn't 0: 0.4 → 0.5 may break, and so may 0.0.4 → 0.0.5.
  const promised = a.findIndex((one) => one !== 0);
  return promised < 0 || at <= promised ? "major" : "ok";
}

/** Whether a range lets that version in, where it is one of the three kinds an update may write. */
export const allows = (range: string | null, version: string | null): boolean =>
  !versionOf(range) || (version !== null && Bun.semver.satisfies(version, range ?? ""));

/** One list of a manifest on both sides: the same names, each a step on at most. */
export function listStep(was: JsonObject, is: JsonObject): Verdict {
  if (was.has.size !== is.has.size) return "diff";
  return worst(
    [...was.has].map(([name, before]) => {
      const after = is.has.get(name);
      if (after && same(before, after)) return "ok";
      return step(stringOf(before), stringOf(after));
    }),
  );
}
