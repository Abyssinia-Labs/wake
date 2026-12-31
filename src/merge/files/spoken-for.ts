// The names under which a lockfile may not gain npm's own package of that
// name, because something else is meant by them there: another package under
// an alias, one that isn't npm's, or what the owner put in its place.
import { type Format, objectOf } from "./formats";
import { type Json, type JsonObject, stringOf } from "./read-json";
import { LISTS } from "./versions";

type All = ReadonlyMap<string, Json>;

/** Each name that is asked for as another package: `"a": "npm:b@^1.0.0"`. */
function aliasesOf(one: Json): string[] {
  const parts = one.kind === "array" ? one.has : [one];
  return parts
    .flatMap((part) => LISTS.flatMap((list) => [...(objectOf(objectOf(part)?.get(list)) ?? [])]))
    .flatMap(([name, range]) => (/^npm:/i.test(stringOf(range) ?? "") ? [name] : []));
}

/** Those of a lockfile, on one side of the change. */
export const spokenFor = (format: Format, workspaces: All, packages: All): string[] => [
  ...[...workspaces.values(), ...packages.values()].flatMap(aliasesOf),
  ...[...packages].flatMap(([key, one]) => (format.isOther(key, one) ? [format.nameAt(key)] : [])),
];

const WORD = /(?:@[A-Za-z0-9][\w.-]*\/)?[A-Za-z0-9][\w.-]*/g;
const wordsIn = (v: Json): string[] => {
  if (v.kind === "object") {
    return [...v.has].flatMap(([key, one]) => [...(key.match(WORD) ?? []), ...wordsIn(one)]);
  }
  if (v.kind === "array") return v.has.flatMap(wordsIn);
  return stringOf(v)?.match(WORD) ?? [];
};

/**
 * What the owner said to use instead of what is asked for. Those can be
 * nested, by path or for one range alone, so every name in there counts.
 */
export const overridden = (manifest: JsonObject): string[] =>
  ["overrides", "resolutions"].flatMap((list) => {
    const one = manifest.has.get(list);
    return one ? wordsIn(one) : [];
  });
