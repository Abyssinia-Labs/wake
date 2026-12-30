// `wake:toMerge` and `wake:merged` over both transports (calls.ts), and what
// Wake keeps of a merge on this machine (kept.ts).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getFunctionName } from "convex/server";
import { fix, MADE } from "../test-merge";
import { convexMerges, httpMerges } from "./calls";
import { type KeptMerge, keepMerge, mergesFile, readKept } from "./kept";

const done = { merged: true, commit: MADE } as const;

describe("over Convex", () => {
  type Client = Parameters<typeof convexMerges>[0];
  const placed = (answer: () => unknown, refusedBy = (_: unknown) => false) => {
    const calls: [string, unknown][] = [];
    const hear: { value?: (v: unknown) => void; error?: (e: Error) => void; stopped?: true } = {};
    const client = {
      mutation: async (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
        calls.push([getFunctionName(ref), args]);
        return answer();
      },
      onUpdate: (
        ref: Parameters<typeof getFunctionName>[0],
        args: unknown,
        value: (v: unknown) => void,
        error: (e: Error) => void,
      ) => {
        calls.push([getFunctionName(ref), args]);
        Object.assign(hear, { value, error });
        return () => {
          hear.stopped = true;
        };
      },
    } as unknown as Client;
    return { calls, hear, merges: convexMerges(client, "ak_x", refusedBy) };
  };

  test("lists by the place key alone, and stops when it is told to", () => {
    const { calls, hear, merges } = placed(() => null);
    const lists: unknown[] = [];
    const stop = merges.watch(
      (list) => lists.push(list),
      () => lists.push("missing"),
    );
    hear.value?.([fix]);
    hear.error?.(new Error("Server Error"));
    expect(calls).toEqual([["wake:toMerge", { key: "ak_x" }]]);
    expect(lists).toEqual([[fix], "missing"]);
    stop();
    expect(hear.stopped).toBe(true);
  });

  test("a key that opens nothing now has no list, and isn't an app without the function", () => {
    const seen: unknown[] = [];
    const { hear, merges } = placed(
      () => null,
      (error) => {
        seen.push(error);
        return true;
      },
    );
    const none: boolean[] = [];
    merges.watch(
      () => {},
      (missing) => none.push(missing),
    );
    hear.error?.(new Error("UNPAIRED"));
    expect([seen.length, none]).toEqual([1, [false]]);
  });

  test("tells the outcome; an answer it can't read counts as none", async () => {
    const { calls, merges } = placed(() => ({ taken: true }));
    expect(await merges.tell("row1", done)).toBe(true);
    expect(calls).toEqual([["wake:merged", { key: "ak_x", id: "row1", outcome: done }]]);
    expect(await placed(() => ({ taken: false })).merges.tell("row1", done)).toBe(false);
    expect(await placed(() => "ok").merges.tell("row1", done)).toBeNull();
    const down = placed(() => {
      throw new Error("offline");
    });
    expect(await down.merges.tell("row1", done)).toBeNull();
  });
});

describe("over HTTP", () => {
  const served = (answer: (path: string) => Response) => {
    const calls: [string, unknown][] = [];
    const waits: number[] = [];
    const closed = new AbortController();
    const merges = httpMerges({
      call: async (path, body) => {
        calls.push([path, body]);
        return answer(path);
      },
      sleep: async (ms) => {
        waits.push(ms);
        await Bun.sleep(1);
      },
      closed: closed.signal,
    });
    return { calls, waits, closed, merges };
  };

  test("asks every minute, and no more once it is stopped or the place is closed", async () => {
    for (const end of ["stop", "close"]) {
      const { calls, waits, closed, merges } = served(() => Response.json([fix]));
      const lists: unknown[] = [];
      const stop = merges.watch(
        (list) => lists.push(list),
        () => {},
      );
      await Bun.sleep(10);
      if (end === "stop") stop();
      else closed.abort();
      await Bun.sleep(5);
      const asked = calls.length;
      expect(asked).toBeGreaterThan(1);
      expect([calls[0], lists[0], waits[0]]).toEqual([["merges", undefined], [fix], 60_000]);
      await Bun.sleep(5);
      expect(calls).toHaveLength(asked);
    }
  });

  test("a 404 is an app without it, asked again in an hour; any other failure is no list for now", async () => {
    const answers = [
      () => new Response("", { status: 404 }),
      () => new Response("", { status: 500 }),
      () => new Response("<html>"),
      () => {
        throw new Error("offline");
      },
    ];
    let asked = 0;
    const { waits, closed, merges } = served(() => {
      const next = answers[asked++];
      if (next) return next();
      closed.abort();
      return new Response("", { status: 500 });
    });
    const none: boolean[] = [];
    merges.watch(
      () => {
        throw new Error("no list came");
      },
      (missing) => none.push(missing),
    );
    await Bun.sleep(20);
    expect(none).toEqual([true, false, false, false]);
    expect(waits.slice(0, 4)).toEqual([3_600_000, 60_000, 60_000, 60_000]);
  });

  test("tells the outcome in its body", async () => {
    const { calls, merges } = served(() => Response.json({ taken: true }));
    expect(await merges.tell("row1", done)).toBe(true);
    expect(calls).toEqual([["merged", { id: "row1", outcome: done }]]);
    const failing = served(() => new Response("", { status: 503 }));
    expect(await failing.merges.tell("row1", done)).toBeNull();
  });
});

describe("what is kept", () => {
  const dirs: string[] = [];
  afterAll(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  });
  const one: KeptMerge = {
    ...fix,
    domain: "acme.dev",
    at: 1,
    outcome: done,
    told: false,
  };

  test("each fix once, the last 50, and no line that can't be read", async () => {
    const home = await mkdtemp(join(tmpdir(), "wake-merges-"));
    dirs.push(home);
    const file = mergesFile({ home });
    expect(await readKept(file)).toEqual([]);
    await keepMerge(file, one);
    await keepMerge(file, { ...one, told: true });
    expect(await readKept(file)).toEqual([{ ...one, told: true }]);
    await Promise.all(
      Array.from({ length: 60 }, (_, i) => keepMerge(file, { ...one, id: `other${i}` })),
    );
    expect(await readKept(file)).toHaveLength(50);
    // Another pull request under the same id is another fix, and takes nobody's place.
    await writeFile(file, JSON.stringify([one]));
    await keepMerge(file, { ...one, pull: 14 });
    expect(await readKept(file)).toEqual([one, { ...one, pull: 14 }]);
    const bad = [{ ...one, outcome: { merged: true } }, { ...one, head: "main" }, 7];
    await writeFile(file, JSON.stringify([one, ...bad]));
    expect(await readKept(file)).toEqual([one]);
    await writeFile(file, "{");
    expect(await readKept(file)).toEqual([]);
  });
});
