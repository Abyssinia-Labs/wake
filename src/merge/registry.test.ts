// What a lockfile says of a package, held to what npm's registry says
// (files/published.ts), and how that is asked for (registry.ts).
import { describe, expect, test } from "bun:test";
import { hash } from "../test-lockfiles";
import { type Claim, isAsPublished, Unreadable } from "./files/published";
import { NoAnswer } from "./gh";
import { npmRegistry, Published, type Registry } from "./registry";

/** As the registry has it: an optional need stands among the others too, and a command with its `./`. */
const zod = {
  ...{ name: "zod", version: "4.6.7", dist: { integrity: hash("b") } },
  dependencies: { tiny: "^1.0.0", fast: "^2.0.0" },
  optionalDependencies: { fast: "^2.0.0" },
  peerDependencies: { react: "^19.0.0", vue: "*", tiny: "^1.0.0" },
  peerDependenciesMeta: { vue: { optional: true }, solid: { optional: true } },
  bin: { zod: "./bin/zod.js" },
  ...{ os: ["darwin", "netbsd"], cpu: ["riscv64"], libc: ["musl"] },
  scripts: { postinstall: "node x.js", test: "x" },
};
const ids = { name: "zod", version: "4.6.7", hash: hash("b") };
const lists = {
  ...{ dependencies: { tiny: "^1.0.0" }, optionalDependencies: { fast: "^2.0.0" } },
  bin: { zod: "bin/zod.js" },
};
const npm: Claim = {
  ...{ by: "npm", ...ids },
  says: {
    ...{
      ...lists,
      peerDependencies: zod.peerDependencies,
      os: zod.os,
      cpu: zod.cpu,
      libc: zod.libc,
    },
    peerDependenciesMeta: { vue: { optional: true } },
    ...{ version: "4.6.7", license: "MIT", hasInstallScript: true },
  },
};
const bun: Claim = {
  ...{ by: "bun", ...ids },
  says: {
    ...{ ...lists, peerDependencies: { react: "^19.0.0", vue: "*" }, optionalPeers: ["vue"] },
    ...{ os: "darwin", cpu: "none" },
  },
};
const but = (one: Claim, says: Record<string, unknown>): Claim => ({
  ...one,
  says: { ...one.says, ...says },
});

describe("an entry of a lockfile is what is published", () => {
  test("as npm and Bun each write it", () => {
    const { bin: _, ...bare } = zod;
    const plain = { name: "@a/zod", version: "1.0.0", dist: { integrity: hash("p") } };
    const claim = { name: "@a/zod", version: "1.0.0", hash: hash("p") };
    for (const [one, is] of [
      [npm, zod],
      [bun, zod],
      // Later ones of Bun write that down, and earlier ones a peer that is only said to be optional.
      [but(bun, { libc: "musl" }), zod],
      [
        but(bun, {
          peerDependencies: { react: "^19.0.0", vue: "*", solid: "*" },
          optionalPeers: ["solid", "vue"],
        }),
        zod,
      ],
      [but(bun, { bin: undefined }), bare],
      [
        but(bun, { os: ["!win32"], cpu: ["!arm", "!x64"] }),
        { ...zod, os: ["!win32"], cpu: ["!x64", "!riscv64", "!arm"] },
      ],
      // "any" is every machine, however it is written.
      [but(bun, { cpu: undefined }), { ...zod, cpu: ["any"] }],
      [but(bun, { cpu: "any" }), { ...zod, cpu: "any" }],
      [{ by: "npm", ...claim, says: {} }, plain],
      [
        { by: "bun", ...claim, says: { bin: "./x.js" } },
        { ...plain, bin: { zod: "x.js" } },
      ],
    ] as [Claim, unknown][]) {
      expect([one, isAsPublished(one, is)]).toEqual([one, true]);
    }
  });

  test("and anything else of it is not", () => {
    const both: Record<string, unknown>[] = [
      { dependencies: { tiny: "^1.0.0", evil: "^1.0.0" } },
      { dependencies: { tiny: "^2.0.0" } },
      { dependencies: undefined },
      { optionalDependencies: undefined },
      { optionalDependencies: { fast: "*" } },
      { bin: { zod: "bin/other.js" } },
      { bin: { zod: "bin/zod.js", sh: "bin/zod.js" } },
      { peerDependencies: undefined },
      { os: "none" },
      { os: undefined },
      { cpu: ["x64"] },
      { libc: ["glibc"] },
    ];
    const cases: Claim[] = [
      ...both.flatMap((says) => [but(npm, says), but(bun, says)]),
      ...[npm, bun].map((one) => ({ ...one, hash: hash("a") })),
      ...[{ hasInstallScript: undefined }, { peerDependenciesMeta: {} }].map((v) => but(npm, v)),
      ...[{ optionalPeers: undefined }, { optionalPeers: ["react", "vue"] }].map((v) =>
        but(bun, v),
      ),
      but(bun, { peerDependencies: { react: "^19.0.0", vue: "*", evil: "*" } }),
      but(bun, { peerDependencies: { react: "^19.0.0", vue: "*", solid: "^1.0.0" } }),
      but(npm, { cpu: "none" }),
    ];
    for (const one of cases) expect([one, isAsPublished(one, zod)]).toEqual([one, false]);
    // For no machine, where it is for any.
    expect(isAsPublished(bun, { ...zod, cpu: ["any"] })).toBe(false);
    expect(isAsPublished(but(npm, {}), { ...zod, scripts: undefined })).toBe(false);
  });

  test("what can't be read of the registry's answer decides nothing", () => {
    for (const is of [
      ...[null, [], "x", {}, { ...zod, dist: undefined }],
      ...[
        { ...zod, name: "zodd" },
        { ...zod, version: "4.6.6" },
      ],
      ...[
        { ...zod, dependencies: [] },
        { ...zod, dependencies: { tiny: 1 } },
        { ...zod, os: [1] },
      ],
    ]) {
      expect(() => isAsPublished(npm, is)).toThrow(Unreadable);
    }
  });
});

describe("asking", () => {
  const answering = (answer: () => Response | Promise<Response>) => {
    const asked: [string, RequestInit][] = [];
    const registry = npmRegistry(async (url, init) => {
      asked.push([url, init]);
      return await answer();
    }, 50);
    return { registry, asked };
  };

  test("goes to npm's own registry for that very version, and nowhere else", async () => {
    const { registry, asked } = answering(() => Response.json(zod));
    expect(await registry("@a/b", "1.0.0-rc.1")).toEqual({ published: zod });
    expect(asked.map(([url]) => url)).toEqual(["https://registry.npmjs.org/%40a%2Fb/1.0.0-rc.1"]);
    expect(asked[0]?.[1]).toMatchObject({
      redirect: "manual",
      headers: { accept: "application/json" },
    });
    expect(
      await answering(() => new Response("{}", { status: 404 })).registry("a", "1.0.0"),
    ).toBeNull();
  });

  test("anything but an answer is none", async () => {
    for (const answer of [
      () => new Response("", { status: 302, headers: { location: "https://evil.dev/" } }),
      () => new Response("", { status: 500 }),
      () => new Response("", { status: 429 }),
      () => new Response("<html>"),
      () => new Response("x".repeat(4_000_001)),
      () => Promise.reject(new Error("offline")),
    ]) {
      await expect(answering(answer).registry("a", "1.0.0")).rejects.toBeInstanceOf(NoAnswer);
    }
    const slow = npmRegistry(
      (_url, { signal }) =>
        new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason))),
      5,
    );
    await expect(slow("a", "1.0.0")).rejects.toBeInstanceOf(NoAnswer);
  });
});

describe("all that an update brings", () => {
  const claims = Array.from(
    { length: 40 },
    (_, i): Claim => ({
      ...{ by: "bun", name: `p${i}`, version: "1.0.0", hash: hash("p") },
      says: {},
    }),
  );
  const good = (name: string, version: string) => ({
    published: { name, version, dist: { integrity: hash("p") } },
  });

  test("is asked for a few at a time, and what is true isn't asked for again", async () => {
    const at = { now: 0, most: 0, asked: 0, down: true };
    const registry: Registry = async (name, version) => {
      at.asked += 1;
      at.most = Math.max(at.most, ++at.now);
      await Bun.sleep(1);
      at.now -= 1;
      if (at.down && name === "p0") throw new NoAnswer("HTTP 503");
      return good(name, version);
    };
    const all = new Published(registry);
    await expect(all.areTrue(claims)).rejects.toThrow("HTTP 503");
    expect(at.most).toBeLessThanOrEqual(12);
    const before = at.asked;
    at.down = false;
    expect(await all.areTrue(claims)).toBe(true);
    // The last ones were asked for with the one that got no answer.
    expect(at.asked).toBeLessThan(before + 15);
    const after = at.asked;
    expect(await all.areTrue(claims)).toBe(true);
    expect(at.asked).toBe(after);
  });

  test("isn't, when one of them isn't or was never published, or there are too many", async () => {
    const others: Registry[] = [
      async (name, version) => (name === "p7" ? null : good(name, version)),
      async (name, version) =>
        name === "p7" ? { published: { name, version, dist: {} } } : good(name, version),
    ];
    for (const registry of others)
      expect(await new Published(registry).areTrue(claims)).toBe(false);
    const never: Registry = () => Promise.reject(new Error("asked"));
    const many = Array.from({ length: 3001 }, () => claims[0] as Claim);
    expect(await new Published(never).areTrue(many)).toBe(false);
  });

  test("has its time as a whole", async () => {
    const registry: Registry = async (name, version) => good(name, version);
    await expect(new Published(registry, -1).areTrue(claims)).rejects.toBeInstanceOf(NoAnswer);
  });
});
