import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readAsked } from "./asked";
import { readHistory } from "./history";
import { listenerRecords } from "./listener-records";
import { mayBeOpen } from "./listener-tidy";

test("it isn't idle until all it was given is on the disk, and then says so", async () => {
  const dir = await mkdtemp(join(tmpdir(), "wake-records-"));
  try {
    let told = 0;
    const p = {
      history: join(dir, "history.json"),
      activity: join(dir, "activity"),
      asked: join(dir, "asked.json"),
    };
    const records = listenerRecords(p, () => {
      told += 1;
    });
    expect(records.isIdle).toBe(true);
    records.asked("app.example", ["acme/widgets"]);
    records.step("app", "s1", "Reading");
    records.end({
      app: "app",
      ref: "A-1",
      sessionId: "s",
      cwd: "/w",
      startedAt: 1,
      name: "amber-heron",
      tool: "claude",
      summons: "s1",
      finishedAt: 2,
      outcome: "done",
    });
    expect(records.isIdle).toBe(false);
    for (let i = 0; i < 100 && !records.isIdle; i += 1) await Bun.sleep(5);
    expect(records.isIdle).toBe(true);
    expect(told).toBeGreaterThan(0);
    expect(await readHistory(p.history)).toHaveLength(1);
    expect(await readAsked(p.asked)).toEqual({ "app.example": ["acme/widgets"] });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a tab that herdr doesn't tell about in time counts as open, so its folder stays", async () => {
  const answers = (code: number) => async () => ({ code, stdout: "", stderr: "" });
  expect(await mayBeOpen(answers(0), "a")).toBe(true);
  expect(await mayBeOpen(answers(124), "a")).toBe(true);
  expect(await mayBeOpen(answers(1), "a")).toBe(false);
});
