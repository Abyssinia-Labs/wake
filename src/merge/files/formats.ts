// How npm's and Bun's lockfiles write a package from npm's own registry, read
// as npm and Bun read them. The shapes allowed here are listed, and any other
// is a person's to look at.
import type { Claim } from "./published";
import { type Json, type JsonObject, stringOf } from "./read-json";
import { LISTS } from "./versions";

const NAME = "(?:@[A-Za-z0-9][A-Za-z0-9._-]*/)?[A-Za-z0-9][A-Za-z0-9._-]*";
const NAMED = new RegExp(`^${NAME}$`);
const IN_NPM = "node_modules/";
const BUN_KEY = new RegExp(`^${NAME}(?:/${NAME})*$`);
const NPM_KEY = new RegExp(`^${IN_NPM}${NAME}(?:/${IN_NPM}${NAME})*$`);
export const VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;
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

/** How one kind of lockfile is read. */
export type Format = {
  trailing: boolean;
  version: number;
  /** What the file has beside its version, its workspaces and its packages. */
  workspaces(root: JsonObject): ReadonlyMap<string, Json> | null;
  packages(root: JsonObject): ReadonlyMap<string, Json> | null;
  /** The parts that are judged on their own; every other has to be the same. */
  parts: readonly string[];
  /** What it says of the package at `key`, when that is one from npm's registry under its own name. */
  known(key: string, one: Json, workspaces: ReadonlyMap<string, Json>): Claim | null;
  /** The name that the package at `key` is found by. */
  nameAt(key: string): string;
  /** Whether what stands there is said to be something else than npm's own package of that name. */
  isOther(key: string, one: Json): boolean;
  /** `name@version`, however unusual the package is; null when it says none. */
  idOf(key: string, one: Json): string | null;
  /** What of it may not change while its version stays. */
  weighs(one: Json): Json;
  /** Where a workspace finds a package it depends on, the first that is there. */
  places(workspace: string, itself: Json, name: string): string[];
};

export const objectOf = (v: Json | undefined): ReadonlyMap<string, Json> | null =>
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
export const but = (v: Json, keys: readonly string[]): Json =>
  v.kind === "object"
    ? { ...v, has: new Map([...v.has].filter(([key]) => !keys.includes(key))) }
    : v;

const plainOf = (one: JsonObject): Record<string, unknown> =>
  Object.fromEntries([...one.has].map(([key, v]) => [key, plain(v)]));
const plain = (v: Json): unknown =>
  v.kind === "object" ? plainOf(v) : v.kind === "array" ? v.has.map(plain) : v.value;

/** The package a path of names ends in: `a/@b/c` is `@b/c`. */
const lastName = (key: string): string => key.match(/(?:@[^/]+\/)?[^/]+$/)?.[0] ?? "";

export const BUN: Format = {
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
    if (!isOwn || info?.kind !== "object" || !fits(info.has, BUN_INFO)) return null;
    return { by: "bun", name, version, hash: stringOf(hash) ?? "", says: plainOf(info) };
  },
  nameAt: lastName,
  isOther: (key, one) => {
    if (one.kind !== "array") return true;
    const [id, registry] = one.has.map(stringOf);
    const at = `${lastName(key)}@`;
    return !(id?.startsWith(at) && VERSION.test(id.slice(at.length)) && registry === "");
  },
  idOf: (_key, one) => (one.kind === "array" ? stringOf(one.has[0]) : null),
  weighs: (one) =>
    one.kind === "array" ? { ...one, has: one.has.map((part) => but(part, ["bundled"])) } : one,
  places: (workspace, itself, name) => {
    const own = workspace && stringOf(objectOf(itself)?.get("name"));
    return own ? [`${own}/${name}`, name] : [name];
  },
};

const npmName = (key: string): string => key.slice(key.lastIndexOf(IN_NPM) + IN_NPM.length);
const npmAddress = (name: string, version: string): string =>
  `https://registry.npmjs.org/${name}/-/${name.split("/").at(-1)}-${version}.tgz`;

const NPM_NOTES = ["dev", "optional", "devOptional", "peer", "license", "funding", "deprecated"];
const splitNpm = (all: ReadonlyMap<string, Json> | null, installed: boolean) =>
  all && new Map([...all].filter(([key]) => key.split("/").includes("node_modules") === installed));

export const NPM: Format = {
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
    const name = npmName(key);
    const version = stringOf(one.has.get("version")) ?? "";
    const hash = stringOf(one.has.get("integrity")) ?? "";
    const isOwn =
      workspaces.has(workspace) &&
      (at === 0 || key[at - 1] === "/") &&
      NPM_KEY.test(key.slice(at)) &&
      VERSION.test(version) &&
      stringOf(one.has.get("resolved")) === npmAddress(name, version) &&
      HASH.test(hash);
    return isOwn ? { by: "npm", name, version, hash, says: plainOf(one) } : null;
  },
  nameAt: npmName,
  isOther: (key, one) => {
    const its = objectOf(one);
    if (!its || its.has("link") || its.has("name")) return true;
    const [version, resolved] = [its.get("version"), its.get("resolved")].map(stringOf);
    // One that is packed inside another says no address.
    return Boolean(resolved) && resolved !== npmAddress(npmName(key), version ?? "");
  },
  idOf: (key, one) => {
    const version = stringOf(objectOf(one)?.get("version"));
    return version && `${npmName(key)}@${version}`;
  },
  weighs: (one) => but(one, NPM_NOTES),
  // Its own folder first, then each one above it.
  places: (workspace, _itself, name) => {
    const path = workspace === "" ? [] : workspace.split("/");
    const folders = path.map((_, i) => `${path.slice(0, path.length - i).join("/")}/`);
    return [...folders, ""].map((at) => `${at}${IN_NPM}${name}`);
  },
};
