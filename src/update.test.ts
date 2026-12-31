import { expect, test } from "bun:test";
import { isNewer, latestVersion, listenerAfter } from "./commands/update";
import { installKindOf } from "./install-kind";

test("a global Bun install is told from a checkout", () => {
  expect(
    installKindOf("/Users/a/.bun/install/global/node_modules/@abyssinia-labs/wake/src/cli.ts"),
  ).toBe("global");
  expect(installKindOf("/Users/a/Projects/wake/src/cli.ts")).toBe("source");
  expect(installKindOf(undefined)).toBe("source");
});

test("a single binary is told apart by its embedded script", () => {
  // What `bun build --compile` reports as argv[1], whatever the binary is called.
  expect(installKindOf("/$bunfs/root/wakectl")).toBe("binary");
  expect(installKindOf("/$bunfs/root/wakectl-darwin-arm64")).toBe("binary");
});

test("versions compare part by part, not as text", () => {
  expect(isNewer("0.1.10", "0.1.9")).toBe(true);
  expect(isNewer("0.2.0", "0.1.9")).toBe(true);
  expect(isNewer("0.1.5", "0.1.5")).toBe(false);
  expect(isNewer("0.1.4", "0.1.5")).toBe(false);
});

test("npm's latest is read, and anything else is refused", async () => {
  const answer = (body: unknown, status = 200) =>
    (async () => Response.json(body, { status })) as unknown as typeof fetch;
  expect(await latestVersion(answer({ latest: "0.1.6", next: "0.2.0-next" }))).toBe("0.1.6");
  await expect(latestVersion(answer({ latest: "../../etc" }))).rejects.toThrow("no latest");
  await expect(latestVersion(answer({}, 500))).rejects.toThrow("500");
});

test("the listener takes the new version up by itself, or its owner is told how", () => {
  const state = { pid: 1, startedAt: 0, updatedAt: 0, apps: {}, runs: [] };
  const run = { app: "a", ref: "A-1", sessionId: "s", cwd: "/w", startedAt: 0 };
  expect(listenerAfter(null)).toContain("isn't running");
  expect(listenerAfter({ ...state, renews: true })).toContain("in a minute or two");
  expect(listenerAfter({ ...state, renews: true, runs: [run] })).toContain("the run going now is");
  expect(listenerAfter({ ...state, renews: true, runs: [run, run] })).toContain("the 2 runs");
  // An older one, whose state can't say that a claim is under way: never restarted from here.
  for (const old of [state, { ...state, renews: false }]) {
    expect(listenerAfter(old)).toContain("while no run is going");
  }
});
