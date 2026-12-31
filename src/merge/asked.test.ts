// What Wake keeps of the requests to bring an update up to date (asked.ts).
import { afterAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HEAD, NEWER } from "../test-merge";
import { askedIn } from "./asked";

const home = mkdtempSync(join(tmpdir(), "wake-asked-"));
const file = join(home, "refreshes.json");
beforeEach(() => rmSync(file, { force: true }));
afterAll(() => rmSync(home, { recursive: true, force: true }));

const DAY = 24 * 60 * 60_000;
const none = () => false;
const [A, B] = ["acme/widgets#1", "acme/widgets#2"];

test("each time is kept by its pull request, and read back by a Wake that starts anew", async () => {
  const asked = askedIn({ home });
  expect(await asked.of(A)).toEqual([]);
  await Promise.all([
    asked.add(A, { head: HEAD, at: 1 }, none),
    asked.add(B, { head: HEAD, at: 2 }, none),
    asked.add(A, { head: NEWER, at: 3 }, none),
  ]);
  expect(await askedIn({ home }).of(A)).toEqual([
    { head: HEAD, at: 1 },
    { head: NEWER, at: 3 },
  ]);
  expect(await askedIn({ home }).of(B)).toEqual([{ head: HEAD, at: 2 }]);
});

test("an old one goes once no app lists it, however many there are until then", async () => {
  const asked = askedIn({ home });
  for (let i = 1; i <= 120; i += 1) await asked.add(`acme/a#${i}`, { head: HEAD, at: i }, none);
  expect(await asked.of("acme/a#1")).toHaveLength(1);
  await asked.add(A, { head: HEAD, at: DAY + 100 }, (pull) => pull === "acme/a#5");
  const left = await Promise.all([5, 6, 120].map((i) => asked.of(`acme/a#${i}`)));
  expect(left.map((one) => one.length)).toEqual([1, 0, 1]);
  // Its own never goes: that would let it be asked for ever.
  await asked.add(A, { head: HEAD, at: 9 * DAY }, none);
  expect(await asked.of(A)).toHaveLength(2);
});

test("a file that can't be read isn't an empty one", async () => {
  const asked = askedIn({ home });
  const good = { head: HEAD, at: 1 };
  for (const text of [
    ...["{", "", "[]", JSON.stringify({ [A]: 5 })],
    JSON.stringify({ [A]: [good, { at: 2 }] }),
    JSON.stringify({ [A]: [good], [B]: [{ head: HEAD, at: "2" }] }),
  ]) {
    writeFileSync(file, text);
    await expect(asked.of(A)).rejects.toThrow("refreshes.json can't be read");
    await expect(asked.add(A, good, none)).rejects.toThrow("refreshes.json can't be read");
  }
});
