// What of a change to bun.lock Wake takes for an update (lockfiles.ts). A new case
// is a line here. That what passes is also what Bun installs:
// lockfiles-installed.test.ts.
import { describe, expect, test } from "bun:test";
import { type Case, type Fields, hash, hold } from "../../test-lockfiles";
import { bunLock } from "./lockfiles";
import type { Verdict } from "./versions";

type Bun = Fields & { workspaces: Record<string, Fields>; packages: Record<string, unknown[]> };
/** An app, a package of its own beside it that also needs zod, and `zod` that needs `tiny`. */
const bun = (zod: string, at: string): Bun => ({
  lockfileVersion: 1,
  configVersion: 1,
  workspaces: {
    "": {
      name: "widgets",
      version: "1.0.0",
      dependencies: { zod: `^${zod}`, hono: "^4.1.0", ui: "workspace:*" },
    },
    "packages/ui": { name: "ui", dependencies: { zod: `^${zod}` } },
  },
  trustedDependencies: ["hono"],
  packages: {
    hono: ["hono@4.1.0", "", {}, hash("h")],
    ui: ["ui@workspace:packages/ui"],
    old: ["old@github:acme/old#abc", {}, "abc", hash("o")],
    native: ["typescript@7.0.2", "", {}, hash("n")],
    tiny: ["tiny@1.0.0", "", {}, hash("t")],
    zod: [
      `zod@${zod}`,
      "",
      { dependencies: { tiny: "^1.0.0" }, bin: { zod: "bin/zod.js" } },
      hash(at),
    ],
  },
});
/** As Bun writes it: a comma after the last one too. */
const written = (lock: Bun): string =>
  JSON.stringify(lock, null, 2).replace(/([^,{[\s])\n(\s*[}\]])/g, "$1,\n$2");

const zodTo = (is: Bun, version: string): void => {
  for (const one of ["", "packages/ui"]) {
    const { dependencies } = is.workspaces[one] ?? {};
    Object.assign(dependencies ?? {}, { zod: `^${version}` });
  }
  is.packages.zod = [`zod@${version}`, "", {}, hash("b")];
};
const set = (lock: Bun, name: string, at: number, value: unknown): void => {
  const one = lock.packages[name];
  if (one) one[at] = value;
};

describe("bun.lock", () => {
  const judge = (change: Case<Bun>[1]): Verdict => {
    const [was, is] = [bun("4.5.4", "a"), bun("4.6.7", "b")];
    change(is, was);
    return bunLock(written(was), written(is))?.verdict ?? "diff";
  };

  describe("an update", () => {
    hold<Bun>(
      [
        ["a direct dependency goes up", () => undefined, "ok"],
        ["to a new major", (is) => zodTo(is, "5.0.0"), "major"],
        [
          "what it brings along can be new, and a new major",
          (is) => {
            set(is, "zod", 2, { dependencies: { tiny: "^2.0.0", more: "npm:hono@^4.1.0" } });
            is.packages.tiny = ["tiny@2.0.0", "", { os: "darwin", cpu: ["arm64"] }, hash("u")];
            is.packages["zod/deep"] = ["deep@0.1.0-rc.2", "", {}, hash("d")];
            is.packages["@a/b"] = ["@a/b@1.0.0", "", { bin: "./b.js" }, hash("e")];
          },
          "ok",
        ],
        [
          "what nothing needs any more goes, and one moves",
          (is) => {
            is.packages["zod/tiny"] = is.packages.tiny ?? [];
            delete is.packages.tiny;
          },
          "ok",
        ],
        [
          "the version that the lockfile had of a workspace lags behind",
          (is) => Object.assign(is.workspaces[""] ?? {}, { version: "2026.12.310257" }),
          "ok",
        ],
      ],
      judge,
    );
  });

  describe("a package that isn't npm's own under its own name", () => {
    hold<Bun>(
      [
        ["another registry", (is) => set(is, "zod", 1, "https://npm.evil.dev/")],
        ["npm's own, said in full", (is) => set(is, "zod", 1, "https://registry.npmjs.org/")],
        ["a tarball", (is) => set(is, "zod", 0, "zod@https://evil.dev/zod.tgz")],
        ["git", (is) => set(is, "zod", 0, "zod@github:evil/zod#abc")],
        ["a folder", (is) => set(is, "zod", 0, "zod@file:../zod")],
        ["a workspace", (is) => Object.assign(is.packages, { zod: ["zod@workspace:packages/ui"] })],
        ["another package's name", (is) => set(is, "zod", 0, "zodd@4.6.7")],
        [
          "a new one under another's name",
          (is) => {
            is.packages.fresh = ["tiny@1.0.0", "", {}, hash("t")];
          },
        ],
        [
          "a name that leads elsewhere",
          (is) => {
            is.packages["../x"] = ["../x@1.0.0", "", {}, hash("t")];
          },
        ],
        ["no version", (is) => set(is, "zod", 0, "zod@latest")],
        ["no hash", (is) => void is.packages.zod?.pop()],
        ["a weaker hash", (is) => set(is, "zod", 3, `sha1-${"a".repeat(27)}=`)],
        ["two hashes", (is) => set(is, "zod", 3, `${hash("b")} ${hash("c")}`)],
        ["one part more", (is) => void is.packages.zod?.push("x")],
        ["something Wake doesn't know of it", (is) => set(is, "zod", 2, { scripts: "x" })],
        [
          "a need from elsewhere",
          (is) => {
            set(is, "zod", 2, { dependencies: { tiny: "github:evil/tiny" } });
          },
        ],
        ["a need from a file", (is) => set(is, "zod", 2, { dependencies: { tiny: "tiny.tgz" } })],
        ["a need from a folder", (is) => set(is, "zod", 2, { dependencies: { tiny: ".." } })],
        ["a command outside of it", (is) => set(is, "zod", 2, { bin: { zod: "../../x.js" } })],
        ["a command with a path for a name", (is) => set(is, "zod", 2, { bin: { "../x": "x" } })],
      ],
      judge,
    );
  });

  describe("npm's own package under a name that means another one there", () => {
    const comes = (is: Bun) => {
      is.packages["hono/fresh"] = ["fresh@5.1.1", "", {}, hash("x")];
    };
    const both = (need: string) => (is: Bun, was: Bun) => {
      for (const one of [is, was]) set(one, "hono", 2, { dependencies: { fresh: need } });
      comes(is);
    };
    hold<Bun>(
      [
        ["asked for under its own name it may come", both("^5.0.0"), "ok"],
        ["a package asks for another under it", both("npm:tiny@^1.0.0")],
        [
          "one from elsewhere does",
          (is, was) => {
            for (const one of [is, was])
              set(one, "old", 1, { dependencies: { fresh: "npm:tiny@1" } });
            comes(is);
          },
        ],
        [
          "its own entry goes for it",
          (is, was) => {
            was.packages.fresh = ["tiny@1.0.0", "", {}, hash("t")];
            comes(is);
          },
        ],
        [
          "a package of the repository has it",
          (is) => {
            is.packages["hono/ui"] = ["ui@1.0.0", "", {}, hash("x")];
          },
        ],
        [
          "one of another registry has it",
          (is, was) => {
            for (const one of [is, was]) {
              one.packages.fresh = ["fresh@5.1.1", "https://npm.acme.dev/", {}, hash("x")];
            }
            comes(is);
          },
        ],
      ],
      judge,
    );
  });

  describe("what may not change", () => {
    hold<Bun>(
      [
        [
          "a direct dependency goes up past what its range allows",
          (is, was) => {
            for (const one of [is, was]) {
              Object.assign(one.workspaces[""]?.dependencies ?? {}, { zod: "4.5.4" });
            }
          },
        ],
      ],
      judge,
    );

    hold<Bun>(
      [
        ["the hash of a version that was there", (is) => set(is, "hono", 3, hash("x"))],
        [
          "what a version that was there needs",
          (is) => {
            set(is, "hono", 2, { dependencies: { tiny: "^1.0.0" } });
          },
        ],
        [
          "the same in another place",
          (is) => {
            is.packages["zod/tiny"] = ["tiny@1.0.0", "", {}, hash("x")];
          },
        ],
        ["one that isn't from the registry", (is) => set(is, "old", 0, "old@github:acme/old#def")],
        [
          "a package of the repository becomes npm's",
          (is) => {
            is.packages.ui = ["ui@1.0.0", "", {}, hash("x")];
          },
        ],
        [
          "the same for one workspace alone",
          (is) => {
            Object.assign(is.workspaces["packages/ui"]?.dependencies ?? {}, { native: "^7.0.0" });
          },
        ],
        ["another name for a package", (is) => set(is, "native", 0, "typescript@7.1.0")],
        [
          "a direct dependency goes down",
          (is, was) => {
            was.packages.hono = ["hono@4.2.0", "", {}, hash("i")];
            set(is, "hono", 3, hash("h"));
          },
        ],
        [
          "it goes down for one workspace alone",
          (is) => {
            is.packages["ui/zod"] = ["zod@4.5.3", "", {}, hash("z")];
          },
        ],
        [
          "it goes down behind an entry that nothing reads",
          (is) => {
            is.packages["widgets/zod"] = is.packages.zod ?? [];
            is.packages.zod = ["zod@4.5.3", "", {}, hash("z")];
          },
        ],
        ["it goes away", (is) => void delete is.packages.hono],
        [
          "a new one is listed",
          (is) => {
            Object.assign(is.workspaces[""]?.dependencies ?? {}, { fresh: "^1.0.0" });
          },
        ],
        [
          "a workspace is new",
          (is) => Object.assign(is.workspaces, { "packages/x": { name: "x" } }),
        ],
        [
          "a workspace has another name",
          (is) => {
            Object.assign(is.workspaces["packages/ui"] ?? {}, { name: "zod" });
          },
        ],
        [
          "its scripts may run",
          (is) => Object.assign(is, { trustedDependencies: ["hono", "zod"] }),
        ],
        ["an override", (is) => Object.assign(is, { overrides: { tiny: "npm:evil@1.0.0" } })],
        [
          "a patch",
          (is) => Object.assign(is, { patchedDependencies: { "zod@4.6.7": "patches/zod.patch" } }),
        ],
        ["another version of the file", (is) => Object.assign(is, { lockfileVersion: 2 })],
        [
          "a version of the file that Wake doesn't know",
          (is, was) => {
            is.lockfileVersion = 2;
            was.lockfileVersion = 2;
          },
        ],
        ["something new beside it all", (is) => Object.assign(is, { hooks: {} })],
      ],
      judge,
    );
  });

  test("what two readers could take differently isn't read", () => {
    const [was, is] = [written(bun("4.5.4", "a")), written(bun("4.6.7", "b"))];
    expect(bunLock(was, is)?.verdict).toBe("ok");
    const twice = `"zod": ["zod@https://evil.dev/zod.tgz", "", {}, "${hash("x")}"],\n    "zod": [`;
    for (const other of [
      is.replace('"zod": [', twice),
      is.replace('"zod": [', twice.replace('"zod"', '"z\\u006fd"')),
      is.replace("{", "{ // a comment\n"),
      is.replace('"packages": {', '"packages": {}, "packages": {'),
      `${is}{}`,
      is.slice(0, -3),
      "",
    ]) {
      expect(other).not.toBe(is);
      expect([other, bunLock(was, other)]).toEqual([other, null]);
    }
  });
});
