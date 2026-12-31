// npm's and Bun's lockfiles on both sides of a dependency update. A package
// that is new or changed has to be one from npm's own registry under its own
// name, with its hash (formats.ts), and what is said of it has to be true
// (published.ts). What was there before and isn't touched stays, however
// unusual it is.
import { BUN, but, type Format, NPM, objectOf, VERSION } from "./formats";
import type { Claim } from "./published";
import { type Json, type JsonObject, readObject, same, stringOf } from "./read-json";
import { spokenFor } from "./spoken-for";
import { allows, LISTS, listStep, type Range, step, type Verdict, worst } from "./versions";

/** Its own version may be another: what the lockfile has of it often lags behind. */
function isOwnVersion(before: JsonObject, after: JsonObject): boolean {
  const [was, is] = [before.has.get("version"), after.has.get("version")];
  return same(was, is) || VERSION.test(stringOf(is) ?? "");
}

/** A lockfile's copy of each manifest: the same but for the versions it lists, and for its own. */
function manifests(was: ReadonlyMap<string, Json>, is: ReadonlyMap<string, Json>): Verdict {
  if (was.size !== is.size) return "diff";
  const judged = ["version", ...LISTS];
  return worst(
    [...was].map(([key, before]) => {
      const after = is.get(key);
      if (before.kind !== "object" || after?.kind !== "object") return "diff";
      if (!same(but(before, judged), but(after, judged))) return "diff";
      if (!isOwnVersion(before, after)) return "diff";
      return worst(
        LISTS.map((name) => {
          const [a, b] = [before.has.get(name), after.has.get(name)];
          if (same(a, b)) return "ok";
          return a?.kind === "object" && b?.kind === "object" ? listStep(a, b) : "diff";
        }),
      );
    }),
  );
}

/** What a change to a lockfile comes to. The rest counts only while `verdict` isn't `diff`. */
export type Lock = {
  verdict: Verdict;
  /** What it says of each package that is new or changed: that has to be true (published.ts). */
  claims: Claim[];
  /** Each range that changed in its copies of the manifests, by workspace: its folder, "" for the root. */
  changed: { workspace: string; range: Range }[];
  /** The range its copy of a manifest has; null without one. */
  copyOf(workspace: string, list: string, name: string): string | null;
  /** The version from npm's registry that a workspace gets of a package; null when it gets none, or another's. */
  versionOf(workspace: string, name: string): string | null;
};

/** The ranges that changed between a manifest's two sides, which list the same names. */
export function changedRanges(before: JsonObject, after: JsonObject): Range[] {
  return LISTS.flatMap((list) => {
    const was = objectOf(before.has.get(list));
    return [...(objectOf(after.has.get(list)) ?? [])].flatMap(([name, one]) =>
      same(was?.get(name), one) ? [] : [{ list, name, range: stringOf(one) ?? "" }],
    );
  });
}

/** Null when it is a person's to look at. */
function lockfile(
  format: Format,
  before: string,
  after: string,
  overridden: readonly string[],
): Lock | null {
  const [was, is] = [readObject(before, format.trailing), readObject(after, format.trailing)];
  if (!was || !is) return null;
  const known = was.has.get("lockfileVersion");
  if (known?.kind !== "other" || known.value !== format.version) return null;
  if (!same(but(was, format.parts), but(is, format.parts))) return null;
  if (!isOwnVersion(was, is)) return null;
  const [wasFor, isFor] = [format.workspaces(was), format.workspaces(is)];
  const [had, has] = [format.packages(was), format.packages(is)];
  if (!wasFor || !isFor || !had || !has) return null;

  const others = new Set([
    ...overridden,
    ...spokenFor(format, wasFor, had),
    ...spokenFor(format, isFor, has),
  ]);
  const claims = new Map<string, Claim>();
  const ids = new Map<string, Json>();
  for (const [key, one] of had) {
    const id = format.idOf(key, one);
    if (id) ids.set(id, format.weighs(one));
  }
  /** Of one that is new or changed: whether it is what npm's registry has under that name. */
  const packaged = (key: string, one: Json): Verdict => {
    const old = had.get(key);
    if (same(old, one)) return "ok";
    // What stood there wasn't from the registry, a workspace of the repository for one.
    if (old && !format.known(key, old, wasFor)) return "diff";
    const its = format.known(key, one, isFor);
    // Real as it may be, something else is meant by that name here.
    if (!its || others.has(its.name)) return "diff";
    // The same version is the same package: its address, its hash and what it needs.
    const before = ids.get(`${its.name}@${its.version}`);
    if (before) return same(before, format.weighs(one)) ? "ok" : "diff";
    // By all it says: the same version twice may say two things.
    claims.set(JSON.stringify(its), its);
    return "ok";
  };
  type All = ReadonlyMap<string, Json>;
  /** What a workspace gets of a package it lists. */
  const at = (all: All, its: All, key: string, itself: Json, name: string) => {
    const place = format.places(key, itself, name).find((one) => all.has(one));
    const one = place === undefined ? undefined : all.get(place);
    const version = place && one && format.known(place, one, its)?.version;
    return { one, version: version || null };
  };
  /** Of one that a manifest here lists: it is the same, or a step on that its range allows. */
  const direct = ([key, itself]: [string, Json]): Verdict => {
    const needs = LISTS.flatMap((list) => [...(objectOf(objectOf(itself)?.get(list)) ?? [])]);
    return worst(
      needs.map(([name, range]) => {
        const [from, to] = [at(had, wasFor, key, itself, name), at(has, isFor, key, itself, name)];
        if (same(from.one, to.one)) return "ok";
        const verdict = step(from.version, to.version);
        // A new major is one, whatever the range says of it.
        return verdict === "ok" && !allows(stringOf(range), to.version) ? "diff" : verdict;
      }),
    );
  };
  const verdict = worst([
    manifests(wasFor, isFor),
    ...[...has].map(([key, one]) => packaged(key, one)),
    ...[...isFor].map(direct),
  ]);
  return {
    verdict,
    claims: [...claims.values()],
    changed: [...isFor].flatMap(([workspace, one]) => {
      const old = wasFor.get(workspace);
      if (one.kind !== "object" || old?.kind !== "object") return [];
      return changedRanges(old, one).map((range) => ({ workspace, range }));
    }),
    copyOf: (workspace, list, name) =>
      stringOf(objectOf(objectOf(isFor.get(workspace))?.get(list))?.get(name)),
    versionOf: (workspace, name) => {
      const itself = isFor.get(workspace);
      return itself ? at(has, isFor, workspace, itself, name).version : null;
    },
  };
}

/** `overridden`: the names for which the manifest beside it says what to use instead. */
export type ReadLock = (
  before: string,
  after: string,
  overridden?: readonly string[],
) => Lock | null;
export const bunLock: ReadLock = (before, after, names = []) => lockfile(BUN, before, after, names);
export const npmLock: ReadLock = (before, after, names = []) => lockfile(NPM, before, after, names);
