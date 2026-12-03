import { expect, test } from "bun:test";
import { read, readPath, shown } from "./commands/read";
import type { Exec } from "./exec";
import type { FenceRecord } from "./run-fence";

const FENCE: FenceRecord = {
  cwd: "/w",
  gitDir: "/c/.git/worktrees/w",
  commonDir: "/c/.git",
  repo: "acme/widgets",
  branch: "gat-1",
  defaultBranch: "main",
  domain: "example.com",
  git: "/usr/bin/git",
  gh: "/usr/bin/gh",
  path: "/usr/bin",
  configHash: "",
};

test("a comment's address becomes one fixed read, and nothing else does", () => {
  expect(readPath("https://github.com/acme/widgets/pull/13#discussion_r7")).toBe(
    "repos/acme/widgets/pulls/comments/7",
  );
  expect(readPath("https://github.com/acme/widgets/issues/12#issuecomment-9")).toBe(
    "repos/acme/widgets/issues/comments/9",
  );
  expect(readPath("https://github.com/acme/widgets/pull/13#issuecomment-9")).toBe(
    "repos/acme/widgets/issues/comments/9",
  );
  expect(readPath("https://github.com/acme/widgets/pull/13#pullrequestreview-5")).toBe(
    "repos/acme/widgets/pulls/13/reviews/5",
  );
  for (const bad of [
    "https://github.com/acme/widgets/pull/13",
    "https://evil.dev/acme/widgets/pull/13#discussion_r7",
    "https://github.com/acme/widgets/pull/13#discussion_r7 -X DELETE",
    "https://github.com/acme/../user/pull/1#discussion_r7",
    "repos/acme/widgets/pulls/comments/7",
  ]) {
    expect(readPath(bad)).toBeNull();
  }
});

test("shows who, where, the code it's on and what it says", () => {
  const out = shown({
    user: { login: "ada" },
    path: "src/login.ts",
    line: 42,
    diff_hunk: "@@ -40,3 +40,3 @@\n-  redirect(undefined)\n+  redirect(next)",
    body: "/wake handle a missing `next` too",
  });
  expect(out).toContain("ada, on src/login.ts:42:");
  expect(out).toContain("  +  redirect(next)");
  expect(out.endsWith("/wake handle a missing `next` too")).toBe(true);
});

test("asks gh for exactly that path, with no flags", async () => {
  const calls: string[][] = [];
  const run: Exec = async (cmd) => {
    calls.push(cmd);
    return { code: 0, stdout: JSON.stringify({ user: { login: "ada" }, body: "hi" }), stderr: "" };
  };
  const fence = async (): Promise<FenceRecord> => ({ ...FENCE, repo: "acme/widgets" });
  await read("https://github.com/acme/widgets/pull/13#discussion_r7", run, fence);
  expect(calls).toEqual([["/usr/bin/gh", "api", "repos/acme/widgets/pulls/comments/7"]]);
  await expect(read("https://github.com/acme/widgets/pull/13", run, fence)).rejects.toThrow(
    "GitHub comment's address",
  );
});

test("reads only the run's own repository (the 2026-12-03 review, C3)", async () => {
  const run: Exec = async () => ({ code: 0, stdout: "{}", stderr: "" });
  const fence = async (): Promise<FenceRecord> => ({ ...FENCE, repo: "acme/widgets" });
  await expect(
    read("https://github.com/person/private/pull/1#discussion_r7", run, fence),
  ).rejects.toThrow("acme/widgets only");
});
