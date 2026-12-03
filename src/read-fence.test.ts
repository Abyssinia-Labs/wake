// The 2026-12-03 review (C4): a run's shell reads nothing in the home but
// its worktree, its clone's git folder and the toolchains.
import { describe, expect, test } from "bun:test";
import { readDenials } from "./read-fence";

const tree: Record<string, string[]> = {
  "/h": [".ssh", ".claude.json", ".claude", ".bun", "Projects", ".git-credentials"],
  "/h/.claude": [".credentials.json", "shell-snapshots", "projects"],
  "/h/Projects": ["app", "other"],
  "/h/Projects/app": [".env", ".git", "src", ".claude"],
  "/h/Projects/app/.claude": ["worktrees", "settings.json"],
  "/h/Projects/app/.claude/worktrees": ["gat-1", "gat-2"],
};
const list = async (dir: string): Promise<string[]> => tree[dir] ?? [];

describe("readDenials", () => {
  test("denies everything beside the path to what a run keeps", async () => {
    const denied = await readDenials({
      home: "/h",
      keep: [
        "/h/Projects/app/.claude/worktrees/gat-1",
        "/h/Projects/app/.git",
        "/h/.bun",
        "/h/.claude/shell-snapshots",
      ],
      list,
    });
    expect(denied.sort()).toEqual(
      [
        "/h/.ssh",
        "/h/.claude.json",
        "/h/.git-credentials",
        "/h/.claude/.credentials.json",
        "/h/.claude/projects",
        "/h/Projects/other",
        "/h/Projects/app/.env",
        "/h/Projects/app/src",
        "/h/Projects/app/.claude/settings.json",
        "/h/Projects/app/.claude/worktrees/gat-2",
      ].sort(),
    );
  });

  test("never a folder on the way to what is kept, which git must look at", async () => {
    const denied = await readDenials({ home: "/h", keep: ["/h/Projects/app/.git"], list });
    for (const above of ["/h", "/h/Projects", "/h/Projects/app"])
      expect(denied).not.toContain(above);
  });

  test("with nothing kept in the home, the whole home", async () => {
    expect(await readDenials({ home: "/h", keep: ["/elsewhere/room"], list })).toEqual(["/h"]);
  });
});

// The PR 68 review (C4): a kept toolchain folder kept its credentials too.
test("git's and cargo's settings are read, their credentials beside them aren't", async () => {
  const { TOOLCHAINS } = await import("./read-fence");
  const home: Record<string, string[]> = {
    "/h": [".config", ".cargo"],
    "/h/.config": ["git"],
    "/h/.config/git": ["config", "ignore", "credentials"],
    "/h/.cargo": ["bin", "registry", "credentials.toml"],
  };
  const denied = await readDenials({
    home: "/h",
    keep: TOOLCHAINS.map((one) => `/h/${one}`),
    list: async (dir) => home[dir] ?? [],
  });
  expect(denied).toContain("/h/.config/git/credentials");
  expect(denied).toContain("/h/.cargo/credentials.toml");
  expect(denied).not.toContain("/h/.config/git/config");
  expect(denied).not.toContain("/h/.cargo/bin");
});
