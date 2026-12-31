// What of a change to package-lock.json Wake takes for an update (lockfiles.ts). A new case
// is a line here. That what passes is also what npm installs:
// lockfiles-installed.test.ts.
import { describe } from "bun:test";
import { type Case, type Fields, hash, hold } from "../../test-lockfiles";
import { npmLock } from "./lockfiles";
import type { Verdict } from "./versions";

type Npm = Fields & { packages: Record<string, Fields> };
const tarball = (name: string, version: string): string =>
  `https://registry.npmjs.org/${name}/-/${name.split("/").at(-1)}-${version}.tgz`;
const packed = (name: string, version: string, at: string): Fields => ({
  ...{ version, resolved: tarball(name, version), integrity: hash(at), license: "MIT" },
});
const npm = (zod: string, at: string): Npm => ({
  name: "widgets",
  version: "1.0.0",
  lockfileVersion: 3,
  requires: true,
  packages: {
    "": {
      name: "widgets",
      version: "1.0.0",
      workspaces: ["packages/*"],
      dependencies: { zod: `^${zod}`, hono: "^4.1.0" },
    },
    "packages/ui": { name: "ui", version: "1.0.0", dependencies: { zod: `^${zod}` } },
    "node_modules/ui": { resolved: "packages/ui", link: true },
    "node_modules/hono": packed("hono", "4.1.0", "h"),
    "node_modules/old": { version: "1.0.0", resolved: "git+ssh://git@github.com/acme/old.git#abc" },
    "node_modules/tiny": packed("tiny", "1.0.0", "t"),
    "node_modules/zod": {
      ...packed("zod", zod, at),
      dependencies: { tiny: "^1.0.0" },
      bin: { zod: "bin/zod.js" },
    },
  },
});

describe("package-lock.json", () => {
  const judge = (change: Case<Npm>[1]): Verdict => {
    const [was, is] = [npm("4.5.4", "a"), npm("4.6.7", "b")];
    change(is, was);
    return npmLock(JSON.stringify(was), JSON.stringify(is))?.verdict ?? "diff";
  };
  const of = (lock: Npm, key: string, fields: Fields): void => {
    lock.packages[key] = { ...lock.packages[key], ...fields };
  };
  const ZOD = "node_modules/zod";

  describe("an update", () => {
    hold<Npm>(
      [
        ["a direct dependency goes up", () => undefined, "ok"],
        [
          "what it brings along can be new, with what npm notes of it",
          (is) => {
            of(is, "node_modules/tiny", { ...packed("tiny", "2.0.0", "u"), dev: true });
            const notes = {
              optional: true,
              engines: { node: ">=20" },
              funding: { url: "https://x.dev" },
            };
            is.packages[`${ZOD}/node_modules/@a/b`] = { ...packed("@a/b", "1.0.0", "e"), ...notes };
            is.packages[`packages/ui/${ZOD}`] = packed("zod", "4.6.6", "f");
          },
          "ok",
        ],
        [
          "the lockfile's own version lags behind",
          (is) => {
            is.version = "1.2.0";
            of(is, "", { version: "1.2.0" });
          },
          "ok",
        ],
        [
          "to a new major",
          (is) => {
            of(is, ZOD, packed("zod", "5.0.0", "e"));
          },
          "major",
        ],
      ],
      judge,
    );
  });

  describe("a package that isn't npm's own under its own name", () => {
    const from = (resolved: string) => (is: Npm) => of(is, ZOD, { resolved });
    hold<Npm>(
      [
        ["another host", from("https://registry.npmjs.org.evil.dev/zod/-/zod-4.6.7.tgz")],
        ["not encrypted", from("http://registry.npmjs.org/zod/-/zod-4.6.7.tgz")],
        ["another package's file", from(tarball("zodd", "4.6.7"))],
        ["another version's file", from(tarball("zod", "4.6.6"))],
        ["a query behind it", from(`${tarball("zod", "4.6.7")}?x`)],
        ["git", from("git+ssh://git@github.com/evil/zod.git#abc")],
        [
          "a folder",
          (is) => Object.assign(is.packages, { [ZOD]: { resolved: "packages/ui", link: true } }),
        ],
        ["another package under its name", (is) => of(is, ZOD, { name: "zodd" })],
        ["no address", (is) => void delete is.packages[ZOD]?.resolved],
        ["no hash", (is) => void delete is.packages[ZOD]?.integrity],
        ["a weaker hash", (is) => of(is, ZOD, { integrity: "sha1-aaaaaaaaaaaaaaaaaaaaaaaaaaa=" })],
        ["packed inside another", (is) => of(is, ZOD, { inBundle: true })],
        ["one with a lockfile of its own", (is) => of(is, ZOD, { hasShrinkwrap: true })],
        ["a need from elsewhere", (is) => of(is, ZOD, { dependencies: { tiny: "evil/tiny" } })],
        ["a command outside of it", (is) => of(is, ZOD, { bin: { zod: "/bin/sh" } })],
        [
          "a place outside",
          (is) => {
            is.packages["../node_modules/tiny"] = packed("tiny", "2.0.0", "u");
          },
        ],
        [
          "a place that only ends like one",
          (is) => {
            is.packages["xnode_modules/a/node_modules/tiny"] = packed("tiny", "2.0.0", "u");
          },
        ],
        [
          "a place in a folder of the repository",
          (is) => {
            is.packages["src/node_modules/tiny"] = packed("tiny", "2.0.0", "u");
          },
        ],
      ],
      judge,
    );
  });

  describe("what may not change", () => {
    hold<Npm>(
      [
        [
          "the hash of a version that was there",
          (is) => {
            of(is, "node_modules/hono", { integrity: hash("x") });
          },
        ],
        [
          "one that isn't from the registry",
          (is) => {
            of(is, "node_modules/old", { resolved: "git+ssh://git@github.com/acme/old.git#def" });
          },
        ],
        [
          "a package of the repository becomes npm's",
          (is) => {
            is.packages["node_modules/ui"] = packed("ui", "1.0.0", "x");
          },
        ],
        [
          "a direct dependency goes down",
          (is) => {
            is.packages["node_modules/hono"] = packed("hono", "4.0.9", "x");
          },
        ],
        [
          "it goes down for one workspace alone",
          (is) => {
            is.packages[`packages/ui/${ZOD}`] = packed("zod", "4.5.3", "z");
          },
        ],
        ["a new one is listed", (is) => of(is, "", { devDependencies: { fresh: "^1.0.0" } })],
        ["its workspaces", (is) => of(is, "", { workspaces: ["packages/*", "x"] })],
        [
          "an older kind of the file",
          (is, was) => {
            is.lockfileVersion = 2;
            was.lockfileVersion = 2;
          },
        ],
        ["something new beside it all", (is) => Object.assign(is, { dependencies: {} })],
      ],
      judge,
    );
  });
});
