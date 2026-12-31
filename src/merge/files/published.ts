// Whether a lockfile says of a package what npm's registry has published
// under that name and version. A lockfile that says something else can bring
// in other code than the one it names. npm and Bun write the same thing in
// different ways, so both sides are brought to one form; what each does was
// read off 14,000 entries of real lockfiles.
import { isRecord } from "../../contract";

/** What a lockfile says of one package: its hash, and beside it whatever stands in its entry. */
export type Claim = {
  by: "npm" | "bun";
  name: string;
  version: string;
  hash: string;
  says: Record<string, unknown>;
};

/** The registry's answer isn't one that can be read: nothing is known then. */
export class Unreadable extends Error {}

type Names = Record<string, string>;

/** `{ name: text }`, and nothing where there is none. */
function namesOf(v: unknown): Names {
  if (v === undefined) return {};
  if (!isRecord(v)) throw new Unreadable();
  return Object.fromEntries(
    Object.entries(v).map(([name, one]) => {
      if (typeof one !== "string") throw new Unreadable();
      return [name, one];
    }),
  );
}
function wordsOf(v: unknown): string[] {
  const words: unknown[] = v === undefined ? [] : Array.isArray(v) ? v : [v];
  return words.map((one) => {
    if (typeof one !== "string") throw new Unreadable();
    return one;
  });
}
const without = (names: Names, ...others: Names[]): Names =>
  Object.fromEntries(
    Object.entries(names).filter(([name]) => !others.some((one) => Object.hasOwn(one, name))),
  );

/** Its commands, each with its file: one file alone is a command of the package's own name. */
function binOf(v: unknown, name: string): Names {
  const all = typeof v === "string" ? { [name.split("/").at(-1) ?? name]: v } : namesOf(v);
  return Object.fromEntries(
    Object.entries(all).map(([command, file]) => [command, file.replace(/^\.\//, "")]),
  );
}

/** The others that it asks for only if they are there. */
function optionalIn(v: unknown): string[] {
  if (v === undefined) return [];
  if (!isRecord(v)) throw new Unreadable();
  return Object.entries(v).flatMap(([name, one]) =>
    isRecord(one) && one.optional === true ? [name] : [],
  );
}

const SCRIPTS = ["preinstall", "install", "postinstall"];

/** The machines Bun knows. It writes down which of these a package is for, and "none" when that is none. */
const BUN_KNOWS = {
  os: ["aix", "android", "darwin", "freebsd", "linux", "openbsd", "sunos", "win32"],
  cpu: ["arm", "arm64", "ia32", "mips", "mipsel", "ppc", "ppc64", "s390", "s390x", "x32", "x64"],
};
/** Those of `known` that `words` allow: `linux`, or all but `!win32`. */
function machinesOf(words: readonly string[], known: readonly string[]): string[] {
  const only = words.filter((one) => !one.startsWith("!"));
  return known.filter(
    (one) => (only.length === 0 || only.includes(one)) && !words.includes(`!${one}`),
  );
}

const same = (a: unknown, b: unknown): boolean => Bun.deepEquals(a, b);
const sameWords = (a: string[], b: string[]): boolean => same([...a].sort(), [...b].sort());

function isForSame(claim: Claim, published: Record<string, unknown>): boolean {
  const { says, by } = claim;
  const isLibc = sameWords(wordsOf(says.libc), wordsOf(published.libc));
  // Bun began to write that down only later.
  if (!isLibc && !(by === "bun" && says.libc === undefined)) return false;
  return (["os", "cpu"] as const).every((what) => {
    const [said, words] = [wordsOf(says[what]), wordsOf(published[what])];
    if (sameWords(said, words)) return true;
    // "any" is what saying nothing means, too.
    const is = words.includes("any") ? [] : words;
    if (sameWords(said, is)) return true;
    if (by !== "bun" || said.length === 0) return false;
    const known = BUN_KNOWS[what];
    const isKnown = said.every((one) => one === "none" || known.includes(one.replace(/^!/, "")));
    return isKnown && same(machinesOf(said, known), machinesOf(is, known));
  });
}

/** `published` is what the registry answered for that name and version. Throws when that can't be read. */
export function isAsPublished(claim: Claim, published: unknown): boolean {
  if (!isRecord(published) || !isRecord(published.dist)) throw new Unreadable();
  const { name, version, dist } = published;
  if (name !== claim.name || version !== claim.version) throw new Unreadable();
  // What was published before npm had such hashes has none, and no lockfile can claim it.
  if (dist.integrity !== claim.hash) return false;

  const { says } = claim;
  const optional = namesOf(published.optionalDependencies);
  // The registry lists an optional one among the others too.
  const needs = without(namesOf(published.dependencies), optional);
  if (!same(namesOf(says.optionalDependencies), optional)) return false;
  if (!same(namesOf(says.dependencies), needs)) return false;

  const mayLack = optionalIn(published.peerDependenciesMeta);
  const peers = namesOf(published.peerDependencies);
  if (claim.by === "npm") {
    if (!same(namesOf(says.peerDependencies), peers)) return false;
    const ofPeers = (all: string[]) => all.filter((one) => Object.hasOwn(peers, one));
    if (!sameWords(ofPeers(optionalIn(says.peerDependenciesMeta)), ofPeers(mayLack))) return false;
    const scripts = isRecord(published.scripts) ? published.scripts : {};
    const isRun = SCRIPTS.some((one) => Boolean(scripts[one]));
    if ((says.hasInstallScript === true) !== isRun) return false;
  } else {
    // Bun leaves out one that is a need already, and may add one that is only said to be optional.
    const said = namesOf(says.peerDependencies);
    const added = Object.keys(said).filter((one) => !Object.hasOwn(peers, one));
    if (!added.every((one) => said[one] === "*" && mayLack.includes(one))) return false;
    if (
      !same(
        without(said, Object.fromEntries(added.map((one) => [one, ""]))),
        without(peers, needs, optional),
      )
    ) {
      return false;
    }
    const isAsked = mayLack.filter((one) => Object.hasOwn(said, one));
    if (!sameWords(wordsOf(says.optionalPeers), isAsked)) return false;
  }
  return (
    same(binOf(says.bin, claim.name), binOf(published.bin, claim.name)) &&
    isForSame(claim, published)
  );
}
