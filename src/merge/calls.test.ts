// `wake:toMerge` and `wake:merged` over both transports (calls.ts).
import { describe, expect, test } from "bun:test";
import { getFunctionName } from "convex/server";
import { fix, HEAD, MADE } from "../test-merge";
import { convexMerges, type Direct, directly, httpMerges } from "./calls";

const done = { merged: true, commit: MADE } as const;
const about = { id: "row1", pull: 12, head: HEAD };

describe("over Convex", () => {
  type Client = Parameters<typeof convexMerges>[0];
  const placed = (answer: () => unknown, refusedBy = (_: unknown) => false) => {
    const calls: [string, unknown][] = [];
    const hear: { value?: (v: unknown) => void; error?: (e: Error) => void; stopped?: true } = {};
    const ask = async (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
      calls.push([getFunctionName(ref), args]);
      return answer();
    };
    const direct = { query: ask, mutation: ask } as unknown as Direct;
    // The one that subscribes has neither: what it would answer or send can be hours old.
    const client = {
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
    return { calls, hear, merges: convexMerges(client, () => direct, "ak_x", refusedBy) };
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
    expect(await merges.tell(fix, done)).toBe(true);
    expect(calls).toEqual([["wake:merged", { key: "ak_x", ...about, outcome: done }]]);
    expect(await placed(() => ({ taken: false })).merges.tell(fix, done)).toBe(false);
    expect(await placed(() => "ok").merges.tell(fix, done)).toBeNull();
    const down = placed(() => {
      throw new Error("offline");
    });
    expect(await down.merges.tell(fix, done)).toBeNull();
  });
});

describe("asked anew", () => {
  test("over Convex: a key that opens nothing by now is forgotten, and no answer is no list", async () => {
    const answers = [
      () => Response.json({ status: "success", value: [fix], logLines: [] }),
      () =>
        Response.json(
          { status: "error", errorMessage: "ConvexError", errorData: "UNPAIRED", logLines: [] },
          { status: 560 },
        ),
      () => new Response("<html>", { status: 502 }),
    ];
    const asked: unknown[] = [];
    const server = Bun.serve({
      port: 0,
      fetch: async (req) => {
        const { path, args } = (await req.json()) as { path: string; args: unknown[] };
        asked.push([new URL(req.url).pathname, path, args[0]]);
        return answers[Math.min(asked.length - 1, 2)]?.() ?? new Response("", { status: 500 });
      },
    });
    try {
      const refused: unknown[] = [];
      const client = {} as Parameters<typeof convexMerges>[0];
      const at = `http://localhost:${server.port}`;
      const merges = convexMerges(
        client,
        () => directly(at),
        "ak_x",
        (error) => {
          refused.push((error as { data?: unknown }).data);
          return true;
        },
      );
      expect(await merges.list()).toEqual([fix]);
      expect(merges.list()).rejects.toThrow();
      expect(merges.list()).rejects.toThrow();
      await Bun.sleep(20);
      expect(refused).toEqual(["UNPAIRED", undefined]);
      expect(asked[0]).toEqual(["/api/query", "wake:toMerge", { key: "ak_x" }]);
      expect(await merges.tell(fix, done)).toBeNull();
      expect(asked[3]).toEqual([
        "/api/mutation",
        "wake:merged",
        { key: "ak_x", ...about, outcome: done },
      ]);
    } finally {
      await server.stop(true);
    }
  });

  test("one that failed is let go, and not sent once the app is back", async () => {
    const state = { asked: 0, up: false };
    const server = Bun.serve({
      port: 0,
      fetch: () => {
        state.asked += 1;
        if (!state.up) return new Response("", { status: 503 });
        return Response.json({ status: "success", value: { taken: true }, logLines: [] });
      },
    });
    try {
      const client = {} as Parameters<typeof convexMerges>[0];
      const direct = () => directly(`http://localhost:${server.port}`);
      const merges = convexMerges(client, direct, "ak_x", () => false);
      expect(await merges.tell(fix, done)).toBeNull();
      state.up = true;
      await Bun.sleep(50);
      expect(state.asked).toBe(1);
      expect(await merges.tell(fix, done)).toBe(true);
      expect(state.asked).toBe(2);
    } finally {
      await server.stop(true);
    }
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

  test("asked anew, only a list that came is one, and each call has its time limit", async () => {
    const stops: unknown[] = [];
    let answer = () => Response.json([fix]);
    const merges = httpMerges({
      call: async (_path, _body, stop) => {
        stops.push(stop);
        return answer();
      },
      sleep: async () => {},
      closed: new AbortController().signal,
    });
    expect(await merges.list()).toEqual([fix]);
    answer = () => new Response("", { status: 404 });
    expect(merges.list()).rejects.toThrow("404");
    answer = () => new Response("<html>");
    expect(merges.list()).rejects.toThrow();
    await merges.tell(fix, done);
    expect(stops).toEqual(Array(4).fill(expect.any(AbortSignal)));
  });

  test("tells the outcome in its body", async () => {
    const { calls, merges } = served(() => Response.json({ taken: true }));
    expect(await merges.tell(fix, done)).toBe(true);
    expect(calls).toEqual([["merged", { ...about, outcome: done }]]);
    const failing = served(() => new Response("", { status: 503 }));
    expect(await failing.merges.tell(fix, done)).toBeNull();
  });
});
