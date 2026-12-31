// The readers of lockfiles (lockfiles.ts) held to what npm and Bun do: each
// change here is really installed, from a registry on this machine. What Wake
// lets through has to give every direct dependency its own package, and none
// an older version than before. A new case is a line in WAYS.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { LOCKFILE, registry, type Tool } from "../../test-registry";
import { bunLock, npmLock } from "./lockfiles";
import { isAsPublished } from "./published";

type Packages = Record<string, unknown>;
/** Changes the packages of an update's lockfile; `old` are those of a version below the one it is from. */
type Way = [what: string, change: (is: Packages, old: Packages) => void, passes: boolean];

const WAYS: Record<Tool, Way[]> = {
  bun: [
    ["as Bun wrote it", () => undefined, true],
    [
      "an older one for both",
      (is, old) => {
        is.zod = old.zod;
      },
      false,
    ],
    [
      "an older one for the package alone",
      (is, old) => {
        is["ui/zod"] = old.zod;
      },
      false,
    ],
    [
      "an older one behind an entry under the app's name, which Bun doesn't read",
      (is, old) => {
        is["widgets/zod"] = is.zod;
        is.zod = old.zod;
      },
      false,
    ],
    [
      "an older one where Bun doesn't read it",
      (is, old) => {
        is["widgets/zod"] = old.zod;
      },
      true,
    ],
    [
      "another package under its name",
      (is) => {
        is.hono = is.tiny;
      },
      false,
    ],
    [
      "one that is said to be for no machine",
      (is) => {
        const [id, registry, info, hash] = is.zod as unknown[];
        is.zod = [id, registry, { ...Object(info), cpu: "none" }, hash];
      },
      false,
    ],
  ],
  npm: [
    ["as npm wrote it", () => undefined, true],
    [
      "an older one for both",
      (is, old) => {
        is["node_modules/zod"] = old["node_modules/zod"];
      },
      false,
    ],
    [
      "an older one for the package alone",
      (is, old) => {
        is["packages/ui/node_modules/zod"] = old["node_modules/zod"];
      },
      false,
    ],
    [
      "another package under its name",
      (is) => {
        is["node_modules/hono"] = is["node_modules/tiny"];
      },
      false,
    ],
    [
      "the older one's hash",
      (is, old) => {
        const { integrity } = Object(old["node_modules/zod"]);
        is["node_modules/zod"] = { ...Object(is["node_modules/zod"]), integrity };
      },
      false,
    ],
    [
      "a need it doesn't have",
      (is) => {
        const its = Object(is["node_modules/zod"]);
        const dependencies = { ...its.dependencies, hono: "^4.0.0" };
        is["node_modules/zod"] = { ...its, dependencies };
      },
      false,
    ],
  ],
};

let there: Awaited<ReturnType<typeof registry>>;
beforeAll(async () => {
  there = await registry();
});
afterAll(() => there.close());
const parsed = (lockfile: string): Record<string, unknown> & { packages: Packages } =>
  JSON.parse(lockfile.replace(/,(\s*[}\]])/g, "$1"));

describe.each(Object.keys(LOCKFILE) as Tool[])("%s", (tool) => {
  // One that isn't on this machine has nothing to compare with.
  test.skipIf(!Bun.which(tool))(
    "what passes is what is installed",
    async () => {
      const read = tool === "bun" ? bunLock : npmLock;
      const judge = (before: string, after: string) => {
        const lock = read(before, after);
        const isTrue = lock?.claims.every((one) =>
          isAsPublished(one, there.published(one.name, one.version)),
        );
        return isTrue ? lock?.verdict : "diff";
      };
      const [old, was, is] = [
        await there.install(tool, "4.5.3"),
        await there.install(tool, "4.5.4"),
        await there.install(tool, "4.6.7"),
      ];
      expect([old.code, was.code, is.code, is.says]).toEqual([0, 0, 0, is.says]);
      const held = WAYS[tool].map(async ([what, change, passes]) => {
        const lock = parsed(is.lockfile);
        change(lock.packages, parsed(old.lockfile).packages);
        const lockfile = JSON.stringify(lock, null, 2);
        expect([what, judge(was.lockfile, lockfile)]).toEqual([what, passes ? "ok" : "diff"]);
        const made = await there.install(tool, "4.6.7", lockfile);
        const got = [made.gets("", "zod"), made.gets("packages/ui", "zod"), made.gets("", "hono")];
        const good = ["zod@4.6.7", "zod@4.6.7", "hono@4.1.0"];
        if (passes) expect([what, made.code, ...got]).toEqual([what, 0, ...good]);
        // Bun installs an older one without a word, so nothing else would hold it.
        else if (tool === "bun") expect([what, ...got]).not.toEqual([what, ...good]);
      });
      await Promise.all(held);
    },
    60_000,
  );
});
