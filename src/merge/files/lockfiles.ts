// npm's and Bun's lockfiles on both sides of a dependency update, read as npm
// and Bun read them. A package that is new or changed has to be one from
// npm's own registry under its own name, with its hash: the shapes allowed
// here are listed, and any other is a person's to look at. What was there
// before and isn't touched stays, however unusual it is.
import { type Json, type JsonObject, readObject, same, stringOf } from "./read-json";
import { LISTS, listStep, step, type Verdict, worst } from "./versions";

const NAME = "(?:@[A-Za-z0-9][A-Za-z0-9._-]*/)?[A-Za-z0-9][A-Za-z0-9._-]*";
const NAMED = new RegExp(`^${NAME}$`);
const IN_NPM = "node_modules/";
const BUN_KEY = new RegExp(`^${NAME}(?:/${NAME})*$`);
const NPM_KEY = new RegExp(`^${IN_NPM}${NAME}(?:/${IN_NPM}${NAME})*$`);
const VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;
const HASH = /^sha512-[A-Za-z0-9+/]{86}==$/;
/**
 * What a package asks of another: a version, a range or a tag, also under
 * another name (`npm:h3@^2.0.1`), and never a place or a file. What is then
 * installed for it is a package of the lockfile, and judged as one.
 */
const RANGE = new RegExp(
  `^(?:npm:${NAME}@)?(?!\\.)(?!.*\\.(?:tgz|tar|tar\\.gz)$)[A-Za-z0-9_.*^~<>=| +-]*$`,
  "i",
);
const COMMAND = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
/** A file of the package itself. */
const FILE = /^(?!\/)(?!(?:.*\/)?\.\.(?:\/|$))[A-Za-z0-9._@+/-]+$/;

/** One package as a lockfile has it, when its shape is one of those allowed. */
type Known = { name: string; version: string };

/** How one kind of lockfile is read. */
type Format = {
  trailing: boolean;
  version: number;
  /** What the file has beside its version, its workspaces and its packages. */
  workspaces(root: JsonObject): ReadonlyMap<string, Json> | null;
  packages(root: JsonObject): ReadonlyMap<string, Json> | null;
  /** The parts that are judged on their own; every other has to be the same. */
  parts: readonly string[];
  /** The package at `key`, from npm's registry under its own name; null when it is anything else. */
  known(key: string, one: Json, workspaces: ReadonlyMap<string, Json>): Known | null;
  /** `name@version`, however unusual the package is; null when it says none. */
  idOf(key: string, one: Json): string | null;
  /** What of it may not change while its version stays. */
  weighs(one: Json): Json;
  /** Where a workspace finds a package it depends on, the first that is there. */
  places(workspace: string, itself: Json, name: string): string[];
};

const objectOf = (v: Json | undefined): ReadonlyMap<string, Json> | null =>
  v?.kind === "object" ? v.has : null;
const isListOfWords = (v: Json): boolean =>
  v.kind === "array" ? v.has.every((one) => one.kind === "string") : v.kind === "string";

/** `{ name: range }`, as a package lists what it needs. */
const isNeeds = (v: Json): boolean =>
  v.kind === "object" &&
  [...v.has].every(([name, range]) => NAMED.test(name) && RANGE.test(stringOf(range) ?? ":"));
/** Its commands: a file of its own, or one for each name. */
const isBin = (v: Json): boolean =>
  [...(objectOf(v) ?? [["bin", v] as const])].every(
    ([name, file]) => COMMAND.test(name) && FILE.test(stringOf(file) ?? ""),
  );
const isAny = (): boolean => true;
const isTrue = (v: Json): boolean => v.kind === "other" && v.value === true;

type Shape = Record<string, (v: Json) => boolean>;
const NEEDS: Shape = {
  ...Object.fromEntries(LISTS.map((name) => [name, isNeeds])),
  bin: isBin,
  os: isListOfWords,
  cpu: isListOfWords,
  libc: isListOfWords,
};
const BUN_INFO: Shape = { ...NEEDS, optionalPeers: isListOfWords, bundled: isTrue };
const NPM_INFO: Shape = {
  ...NEEDS,
  ...{ version: isAny, resolved: isAny, integrity: isAny },
  peerDependenciesMeta: (v) => v.kind === "object",
  // Words for people, and npm's own notes on why it is there.
  ...{ license: isAny, funding: isAny, engines: isAny, deprecated: isAny },
  ...{ hasInstallScript: isTrue, hasShrinkwrap: () => false },
  ...{ dev: isTrue, optional: isTrue, devOptional: isTrue, peer: isTrue },
};
const fits = (has: ReadonlyMap<string, Json>, shape: Shape): boolean =>
  [...has].every(([key, v]) => Object.hasOwn(shape, key) && shape[key]?.(v) === true);

/** Without the keys that say nothing about what is installed. */
const but = (v: Json, keys: readonly string[]): Json =>
  v.kind === "object"
    ? { ...v, has: new Map([...v.has].filter(([key]) => !keys.includes(key))) }
    : v;

/** The package a path of names ends in: `a/@b/c` is `@b/c`. */
const lastName = (key: string): string => key.match(/(?:@[^/]+\/)?[^/]+$/)?.[0] ?? "";

const BUN: Format = {
  trailing: true,
  version: 1,
  parts: ["workspaces", "packages"],
  workspaces: (root) => objectOf(root.has.get("workspaces")),
  packages: (root) => objectOf(root.has.get("packages")),
  // ["zod@4.6.7", "", { dependencies: … }, "sha512-…"]; "" is npm's own registry.
  known: (key, one) => {
    if (one.kind !== "array" || one.has.length !== 4) return null;
    const [id, registry, info, hash] = one.has;
    const name = lastName(key);
    const version = stringOf(id)?.startsWith(`${name}@`)
      ? (stringOf(id)?.slice(name.length + 1) ?? "")
      : "";
    const isOwn =
      BUN_KEY.test(key) &&
      VERSION.test(version) &&
      stringOf(registry) === "" &&
      HASH.test(stringOf(hash) ?? "");
    return isOwn && info?.kind === "object" && fits(info.has, BUN_INFO) ? { name, version } : null;
  },
  idOf: (_key, one) => (one.kind === "array" ? stringOf(one.has[0]) : null),
  weighs: (one) =>
    one.kind === "array" ? { ...one, has: one.has.map((part) => but(part, ["bundled"])) } : one,
  places: (workspace, itself, name) => {
    const own = workspace && stringOf(objectOf(itself)?.get("name"));
    return own ? [`${own}/${name}`, name] : [name];
  },
};

const NPM_NOTES = ["dev", "optional", "devOptional", "peer", "license", "funding", "deprecated"];
const splitNpm = (all: ReadonlyMap<string, Json> | null, installed: boolean) =>
  all && new Map([...all].filter(([key]) => key.split("/").includes("node_modules") === installed));

const NPM: Format = {
  trailing: false,
  version: 3,
  parts: ["packages", "version"],
  workspaces: (root) => splitNpm(objectOf(root.has.get("packages")), false),
  packages: (root) => splitNpm(objectOf(root.has.get("packages")), true),
  // "node_modules/zod": { version, resolved, integrity, … }
  known: (key, one, workspaces) => {
    if (one.kind !== "object" || !fits(one.has, NPM_INFO)) return null;
    const at = key.indexOf(IN_NPM);
    const workspace = key.slice(0, Math.max(at - 1, 0));
    const name = key.slice(key.lastIndexOf(IN_NPM) + IN_NPM.length);
    const version = stringOf(one.has.get("version")) ?? "";
    const address = `https://registry.npmjs.org/${name}/-/${name.split("/").at(-1)}-${version}.tgz`;
    const isOwn =
      workspaces.has(workspace) &&
      NPM_KEY.test(key.slice(at)) &&
      VERSION.test(version) &&
      stringOf(one.has.get("resolved")) === address &&
      HASH.test(stringOf(one.has.get("integrity")) ?? "");
    return isOwn ? { name, version } : null;
  },
  idOf: (key, one) => {
    const version = stringOf(objectOf(one)?.get("version"));
    return version && `${key.slice(key.lastIndexOf(IN_NPM) + IN_NPM.length)}@${version}`;
  },
  weighs: (one) => but(one, NPM_NOTES),
  // Its own folder first, then each one above it.
  places: (workspace, _itself, name) => {
    const path = workspace === "" ? [] : workspace.split("/");
    const folders = path.map((_, i) => `${path.slice(0, path.length - i).join("/")}/`);
    return [...folders, ""].map((at) => `${at}${IN_NPM}${name}`);
  },
};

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

function lockfile(format: Format, before: string, after: string): Verdict {
  const [was, is] = [readObject(before, format.trailing), readObject(after, format.trailing)];
  if (!was || !is) return "diff";
  const known = was.has.get("lockfileVersion");
  if (known?.kind !== "other" || known.value !== format.version) return "diff";
  if (!same(but(was, format.parts), but(is, format.parts))) return "diff";
  if (!isOwnVersion(was, is)) return "diff";
  const [wasFor, isFor] = [format.workspaces(was), format.workspaces(is)];
  const [had, has] = [format.packages(was), format.packages(is)];
  if (!wasFor || !isFor || !had || !has) return "diff";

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
    if (!its) return "diff";
    // The same version is the same package: its address, its hash and what it needs.
    const before = ids.get(`${its.name}@${its.version}`);
    return before && !same(before, format.weighs(one)) ? "diff" : "ok";
  };
  /** Of one that a manifest here lists: it is the same, or a step on as in the manifest. */
  const direct = ([key, itself]: [string, Json]): Verdict => {
    const names = LISTS.flatMap((list) => [...(objectOf(objectOf(itself)?.get(list)) ?? [])]);
    return worst(
      names.map(([name]) => {
        const at = (all: ReadonlyMap<string, Json>, its: ReadonlyMap<string, Json>) => {
          const place = format.places(key, itself, name).find((one) => all.has(one));
          const one = place === undefined ? undefined : all.get(place);
          return { one, version: place && one && format.known(place, one, its)?.version };
        };
        const [from, to] = [at(had, wasFor), at(has, isFor)];
        return same(from.one, to.one) ? "ok" : step(from.version || null, to.version || null);
      }),
    );
  };
  return worst([
    manifests(wasFor, isFor),
    ...[...has].map(([key, one]) => packaged(key, one)),
    ...[...isFor].map(direct),
  ]);
}

export const bunLock = (before: string, after: string): Verdict => lockfile(BUN, before, after);
export const npmLock = (before: string, after: string): Verdict => lockfile(NPM, before, after);
