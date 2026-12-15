import { expect, test } from "bun:test";
import { newerBuild, runningBuild } from "./version";

const here = "123abcd-1797300000000";
const next = "123abcd-1797300001000";

test("only a different deploy prompts, including a rebuild of the same commit", () => {
  expect(runningBuild).toBe("dev");
  expect(newerBuild(runningBuild, { build: next })).toBeNull();
  expect(newerBuild(here, { build: here })).toBeNull();
  expect(newerBuild(here, { build: next })).toBe(next);
});

test("ignores malformed responses", () => {
  for (const answer of [
    null,
    "<html>",
    [],
    {},
    { build: 123 },
    { build: "dev" },
    { build: "bad-1" },
    { build: `${next}!` },
  ]) {
    expect(newerBuild(here, answer)).toBeNull();
  }
});
