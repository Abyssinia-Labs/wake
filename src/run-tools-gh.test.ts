// `wakectl gh` (the 2026-12-03 review, C3): what an agent may ask gh
// outside its sandbox, for the run's own repository only.
import { describe, expect, test } from "bun:test";
import type { FenceRecord } from "./run-fence";
import { ghCall, Refused } from "./run-tools";

const fenceHere = async (_dir: string, _cwd: string): Promise<FenceRecord> => ({
  cwd: "/w",
  gitDir: "/c/.git/worktrees/w",
  commonDir: "/c/.git",
  repo: "acme/widgets",
  branch: "gat-9-x",
  defaultBranch: "main",
  domain: "example.com",
  git: "/usr/bin/git",
  gh: "/usr/bin/gh",
  path: "/usr/bin",
  configHash: "",
});
const fences = "";
const cwd = "";

describe("wakectl gh", () => {
  test("runs for the run's repository only", async () => {
    const r = { ...(await fenceHere(fences, cwd)), gh: "/bin/gh" };
    const call = ghCall(r, ["pr", "comment", "12", "--body-file", "-"]);
    expect(call.args).toEqual([
      "/bin/gh",
      "pr",
      "comment",
      "12",
      "--body-file",
      "-",
      "--repo",
      "acme/widgets",
    ]);
    expect(ghCall(r, ["pr", "create", "--title", "Fix", "--body-file", "b.md"]).args).toEqual(
      expect.arrayContaining(["--head", "gat-9-x", "--base", "main", "--repo", "acme/widgets"]),
    );
    for (const bad of [
      ["pr", "comment", "-R", "attacker/repo", "1", "--body-file", "-"],
      ["pr", "comment", "1", "--repo=attacker/repo", "--body-file", "-"],
      ["pr", "view", "https://github.com/person/private/pull/1"],
      ["pr", "view", "someone-elses-branch"],
      ["pr", "merge", "1"],
      ["api", "repos/x/y"],
      ["pr", "create", "--title", "x", "--base", "refs/heads/main", "--body-file", "-"],
      ["pr", "create", "--title", "x", "--head", "other", "--body-file", "-"],
      ["pr", "create", "--body", "no title"],
      ["pr", "comment", "1", "--body", "a", "--body-file", "-"],
    ]) {
      expect(() => ghCall(r, bad)).toThrow(Refused);
    }
  });

  // The PR 68 review: gh's usual pull-request flags work, for this repository.
  test("pr create takes a body, a base, labels and reviewers", async () => {
    const r = { ...(await fenceHere(fences, cwd)), gh: "/bin/gh" };
    const call = ghCall(r, [
      "pr",
      "create",
      "--title",
      "Fix",
      "--body",
      "Done.",
      "--base",
      "release-2",
      "--label",
      "bug,wake",
      "--reviewer",
      "ada",
      "--assignee",
      "@me",
    ]);
    expect(call.body).toEqual({ from: "text", text: "Done." });
    expect(call.args).toEqual(
      expect.arrayContaining(["--base", "release-2", "--label", "bug,wake", "--head", "gat-9-x"]),
    );
    expect(call.args.filter((one) => one === "--base")).toHaveLength(1);
    expect(() => ghCall(r, ["pr", "create", "--body", "x"])).toThrow("needs --title");
  });
});
