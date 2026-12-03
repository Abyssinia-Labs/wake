// A tool whose login expired is said plainly, not seen as a run that fails
// in a second (the first real run, 2026-12-03).
import { expect, test } from "bun:test";
import type { Exec } from "./exec";
import { signedOutReason, toolSignedIn } from "./tool-signin";

const says =
  (code: number, stdout: string, stderr = ""): Exec =>
  async () => ({ code, stdout, stderr });

test("Claude Code says through claude auth status", async () => {
  expect(await toolSignedIn(says(0, '{"loggedIn":true,"authMethod":"claude.ai"}'), "claude")).toBe(
    true,
  );
  expect(await toolSignedIn(says(1, '{"loggedIn":false}'), "claude")).toBe(false);
  // An older Claude Code without the command never stops a run.
  expect(await toolSignedIn(says(1, "", "error: unknown command 'auth'"), "claude")).toBeNull();
});

test("Codex and Cursor say in words", async () => {
  expect(await toolSignedIn(says(0, "Logged in using ChatGPT"), "codex")).toBe(true);
  expect(await toolSignedIn(says(1, "Not logged in"), "codex")).toBe(false);
  expect(await toolSignedIn(says(0, "✓ Logged in as someone@example.com"), "cursor")).toBe(true);
  expect(await toolSignedIn(says(0, "Not logged in"), "cursor")).toBe(false);
  expect(await toolSignedIn(says(0, "something else"), "cursor")).toBeNull();
});

test("a tool that can't be asked is not called signed out", async () => {
  const broken: Exec = async () => {
    throw new Error("spawn failed");
  };
  expect(await toolSignedIn(broken, "claude")).toBeNull();
});

test("the app hears which tool and the command that signs it in", () => {
  expect(signedOutReason("claude")).toContain("Claude Code isn't signed in");
  expect(signedOutReason("claude")).toContain("claude auth login");
  expect(signedOutReason("codex")).toContain("codex login");
});
