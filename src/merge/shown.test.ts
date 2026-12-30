// What `wakectl merges` shows is written down for a person (shown.ts), and
// nothing the listener does rests on it.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeApp, fakeGitHub, MADE } from "../test-merge";
import { allowing, DOMAIN, MINUTE, machine, REPO } from "../test-merge-machine";
import { mergesFile, readShown, type Shown, show } from "./shown";

let home = "";
beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "wake-merges-"));
});
afterAll(async () => {
  await rm(home, { recursive: true, force: true });
});

const merged: Shown = {
  domain: DOMAIN,
  repo: REPO,
  pull: 12,
  at: 1,
  outcome: { merged: true, commit: MADE },
};
const later = "not merged yet, because its checks still run";

test("one line for each pull request, replaced by what is found next, and the last 50", async () => {
  const file = mergesFile({ home });
  expect(await readShown(file)).toEqual([]);
  await show(file, { domain: DOMAIN, repo: REPO, pull: 12, at: 1, later });
  // The same found again keeps the time it was first found.
  await show(file, { domain: DOMAIN, repo: REPO, pull: 12, at: 9, later });
  expect(await readShown(file)).toEqual([{ domain: DOMAIN, repo: REPO, pull: 12, at: 1, later }]);
  await show(file, merged);
  expect(await readShown(file)).toEqual([merged]);
  // It stays merged, whatever this machine can or can't see of it later.
  const rights = { ...merged, at: 9, outcome: { merged: false, why: "rights" } } as const;
  await show(file, rights);
  await show(file, { domain: DOMAIN, repo: REPO, pull: 12, at: 9, later });
  expect(await readShown(file)).toEqual([merged]);
  await Promise.all(Array.from({ length: 60 }, (_, i) => show(file, { ...merged, pull: 100 + i })));
  expect(await readShown(file)).toHaveLength(50);
  const bad = [{ ...merged, outcome: { merged: true } }, { ...merged, repo: "x" }, 7];
  await writeFile(file, JSON.stringify([merged, ...bad]));
  expect(await readShown(file)).toEqual([merged]);
});

test("missing, broken, unwritable or saying the opposite, the listener does the same", async () => {
  const opposite: Shown = { ...merged, outcome: { merged: false, why: "closed" } };
  const conflict = { status: "DIRTY" };
  for (const [start, before] of [
    [{}, null],
    [{}, "{"],
    [{}, JSON.stringify([opposite])],
    [{}, JSON.stringify([merged])],
    [conflict, null],
    [conflict, JSON.stringify([{ ...merged, pull: 13 }])],
    [{}, "folder"],
  ] satisfies [object, string | null][]) {
    const file = before === "folder" ? home : join(home, `${Bun.randomUUIDv7()}.json`);
    if (before && file !== home) await writeFile(file, before);
    const [hub, plain] = [fakeGitHub(start), fakeGitHub(start)];
    const [app, bare] = [fakeApp(), fakeApp()];
    const one = machine(hub.github, allowing(), { show: (what) => show(file, what) });
    const without = machine(plain.github);
    for (let i = 0; i < 3; i += 1) {
      await one.tick({ [DOMAIN]: app.place }, MINUTE);
      await Bun.sleep(10);
      await without.tick({ [DOMAIN]: bare.place }, MINUTE);
    }
    expect([before, hub.calls, app.reports]).toEqual([before, plain.calls, bare.reports]);
    expect(app.reports).toHaveLength(1);
    if (file === home) expect(one.notes.join()).toContain("Could not write down");
    else expect(await readFile(file, "utf8")).toContain(hub.made.length ? MADE : "conflict");
  }
});
