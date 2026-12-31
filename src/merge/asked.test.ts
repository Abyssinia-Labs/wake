// What Wake keeps of the requests to bring an update up to date (asked.ts).
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askedIn } from "./asked";

const home = mkdtempSync(join(tmpdir(), "wake-asked-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));

test("each time is kept by its commit, and read back by a Wake that starts anew", async () => {
  const asked = askedIn({ home });
  expect(await asked.times("a")).toEqual([]);
  await Promise.all([asked.add("a", 1), asked.add("b", 2), asked.add("a", 3)]);
  expect(await askedIn({ home }).times("a")).toEqual([1, 3]);
  expect(await askedIn({ home }).times("b")).toEqual([2]);
});

test("only the last commits are kept, and a file that can't be read is an empty one", async () => {
  const asked = askedIn({ home });
  for (let i = 0; i < 100; i += 1) await asked.add(`c${i}`, i);
  expect([await asked.times("a"), await asked.times("c0")]).toEqual([[], [0]]);
  writeFileSync(join(home, "refreshes.json"), "{");
  expect(await asked.times("c1")).toEqual([]);
  await asked.add("c1", 5);
  expect(await asked.times("c1")).toEqual([5]);
});
