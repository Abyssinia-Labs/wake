// A proof's way to the app, and what ends it: a stop, on its way or between
// the two times it goes out, and the end of its time.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { defaults } from "../config";
import type { AnyProof, Taken } from "../contract-prove";
import type { RunOptions } from "../run";
import { app, check, fixed, newHome, paths, setUp, tearDown } from "../test-incident";
import { deliver } from "./deliver";

beforeAll(setUp);
afterAll(tearDown);
beforeEach(newHome);

async function send(
  prove: NonNullable<RunOptions["prove"]>,
  how: { left?: () => number; signal?: AbortSignal },
): Promise<{ taken: Taken | null; said: string; took: number }> {
  let said = "";
  const o = {
    config: defaults(),
    paths,
    onEvent: (line: string) => {
      said = line;
    },
    prove,
  } as unknown as RunOptions;
  const proof: AnyProof = {
    what: "request",
    name: "GET /a",
    after: { commit: fixed, status: 200 },
  };
  const from = Date.now();
  const all = { left: () => 60_000, ...how };
  const taken = await deliver(proof, "it", check(fixed), app("codex"), o, all);
  return { taken, said, took: Date.now() - from };
}

test("a stop ends it on its way, and the call hears it", async () => {
  const stop = new AbortController();
  let heard = false;
  const prove = (_proof: AnyProof, signal?: AbortSignal): Promise<Taken | null> => {
    signal?.addEventListener("abort", () => {
      heard = true;
    });
    setTimeout(() => stop.abort(), 30);
    return new Promise(() => {});
  };
  const { taken, said, took } = await send(prove, { signal: stop.signal });
  expect([taken, heard]).toEqual([null, true]);
  expect(took).toBeLessThan(1_000);
  expect(said).toBe("it, kept on this machine only (it ended before the app answered)");
});

test("a stop between two tries ends the wait, and there is no second one", async () => {
  const stop = new AbortController();
  let tries = 0;
  const { took } = await send(
    async () => {
      tries += 1;
      setTimeout(() => stop.abort(), 30);
      return null;
    },
    { signal: stop.signal },
  );
  expect(tries).toBe(1);
  expect(took).toBeLessThan(1_000);
});

test("its time ends it too, and a call that fails is one the app didn't answer", async () => {
  const until = Date.now() + 200;
  let tries = 0;
  const { taken, took } = await send(
    async () => {
      tries += 1;
      throw new Error("offline");
    },
    { left: () => until - Date.now() },
  );
  expect([taken, tries]).toEqual([null, 1]);
  expect(took).toBeLessThan(1_000);
});

test("a wait that took all its time ends it, though the clock has a moment left", async () => {
  // A timer may fire just before the clock gets there, as it did in CI.
  const until = Date.now() + 100;
  let tries = 0;
  const { taken } = await send(
    async () => {
      tries += 1;
      return null;
    },
    { left: () => Math.max(1, until - Date.now()) },
  );
  expect([taken, tries]).toEqual([null, 1]);
});
