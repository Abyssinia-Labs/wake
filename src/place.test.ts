import { describe, expect, test } from "bun:test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import type { PairedApp } from "./config";
import type { Summons } from "./contract";
import type { Direct } from "./merge/calls";
import { type AppClient, connectPlace, isUnpairedError } from "./place";

describe("isUnpairedError", () => {
  test("the app's UNPAIRED, as a ConvexError or as the message a client relays", () => {
    expect(isUnpairedError(new ConvexError("UNPAIRED"))).toBe(true);
    expect(
      isUnpairedError(new Error("[Request ID: x] Server Error Uncaught ConvexError: UNPAIRED")),
    ).toBe(true);
  });
  test("anything else is a failure to report, not a forgotten place", () => {
    expect(isUnpairedError(new ConvexError("TICKET_NOT_FOUND"))).toBe(false);
    expect(isUnpairedError(new Error("WebSocket closed"))).toBe(false);
  });
});

// The PR 81 review, point 4: incidents come on a list of their own, which
// only a Wake that asks its owner's consent reads.
describe("a Convex app's incidents", () => {
  const app: PairedApp = {
    domain: "app.example",
    app: "example",
    agent: { id: "a1", name: "Claude" },
    convexUrl: "https://x.convex.cloud",
    httpBase: "https://app.example",
    pairedAt: 1,
  };
  const ordinary = {
    id: "s1",
    app: "example",
    kind: "assigned",
    target: { kind: "ticket", ref: "ACME-1", url: "https://app.example/t/1" },
    at: 1,
  };
  const fix = {
    ...ordinary,
    id: "i1",
    kind: "incident",
    repo: "acme/widgets",
    branch: "inc-1",
    commit: "a".repeat(40),
  };

  function connected(answer: () => Promise<unknown> = async () => ({ claimed: false })) {
    const calls: [string, unknown][] = [];
    const heard = new Map<string, { value: (v: unknown) => void; error: (e: Error) => void }>();
    const client = {
      mutation: async (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
        calls.push([getFunctionName(ref), args]);
        return await answer();
      },
      onUpdate: (
        ref: Parameters<typeof getFunctionName>[0],
        _args: unknown,
        value: (v: unknown) => void,
        error: (e: Error) => void,
      ) => {
        heard.set(getFunctionName(ref), { value, error });
      },
      close: async () => {},
    } as unknown as AppClient;
    const lists: Summons[][] = [];
    const notes: string[] = [];
    const unpaired: string[] = [];
    const asked: string[] = [];
    const direct = {
      query: async () => {
        throw new ConvexError("UNPAIRED");
      },
    } as unknown as Direct;
    const { place, merges, close } = connectPlace(
      app,
      "ak_secret",
      {
        onList: (_, listed) => lists.push(listed),
        onUnpaired: (domain) => unpaired.push(domain),
        note: (line) => notes.push(line),
      },
      "app.example/claude",
      () => client,
      (url) => {
        asked.push(url);
        return direct;
      },
    );
    return { asked, calls, heard, lists, notes, unpaired, place, merges, close };
  }

  test("join the rest, the app hears once that this Wake takes them, and each is claimed as what it is", async () => {
    const { calls, heard, lists, place } = connected();
    heard.get("wake:pending")?.value([ordinary]);
    heard.get("wake:incidents")?.value([fix]);
    heard.get("wake:incidents")?.value([fix]);
    expect(lists.at(-1)?.map((one) => one.id)).toEqual(["i1", "s1"]);
    await place.claim("i1");
    await place.claim("s1");
    expect(calls).toEqual([
      ["wake:takesIncidents", { key: "ak_secret" }],
      ["wake:claimIncident", { key: "ak_secret", id: "i1" }],
      ["wake:claim", { key: "ak_secret", id: "s1" }],
    ]);
  });

  test("once its connection is closed, a call fails instead of waiting for good", async () => {
    const { place, close } = connected(() => new Promise(() => {}));
    const under = place.finish({ id: "s1", outcome: "done" });
    await close();
    await expect(under).rejects.toThrow("closed");
    await expect(place.finish({ id: "s1", outcome: "done" })).rejects.toThrow("closed");
    await expect(place.claim("s1")).rejects.toThrow("closed");
    expect(await place.waiting("s1", true)).toBe(false);
  });

  test("an app without them says nothing, and its other work goes on", () => {
    const { calls, heard, lists, notes } = connected();
    heard.get("wake:incidents")?.error(new Error("Could not find public function"));
    heard.get("wake:pending")?.value([ordinary]);
    expect(lists.at(-1)?.map((one) => one.id)).toEqual(["s1"]);
    expect(calls).toEqual([]);
    expect(notes).toEqual([]);
  });

  test("a proof goes to `wake:prove` with the key, and an app whose answer isn't one has none", async () => {
    const { calls, place } = connected();
    const side = { commit: "a".repeat(40), result: "failed" } as const;
    const earlier = { files: [], more: 0 };
    const proof = {
      what: "test",
      name: "a.test.ts > a",
      earlier,
      before: side,
      after: side,
    } as const;
    // This client answers every mutation as a claim: not what `wake:prove` says.
    expect(await place.prove("i1", proof)).toBeNull();
    expect(calls).toEqual([["wake:prove", { key: "ak_secret", id: "i1", proof }]]);
  });

  test("its live fixes are asked for by the same key, which the listener forgets once it opens nothing", () => {
    const { calls, heard, notes, unpaired, merges } = connected();
    // Connecting alone asks for none: only a machine that may merge does (merge/merges.ts).
    expect(heard.has("wake:toMerge")).toBe(false);
    const none: boolean[] = [];
    merges.watch(
      () => undefined,
      (missing) => none.push(missing),
    );
    heard.get("wake:toMerge")?.error(new Error("Could not find public function"));
    expect([none, unpaired, notes, calls]).toEqual([[true], [], [], []]);
    heard.get("wake:toMerge")?.error(new ConvexError("UNPAIRED"));
    expect([none, unpaired]).toEqual([[true, false], ["app.example/claude"]]);
  });

  test("the list right before a merge is the deployment's own answer, and may say the key is no good", async () => {
    const { asked, calls, unpaired, merges } = connected();
    expect(merges.list()).rejects.toThrow("UNPAIRED");
    await Bun.sleep(1);
    expect([asked, unpaired, calls]).toEqual([
      ["https://x.convex.cloud"],
      ["app.example/claude"],
      [],
    ]);
  });

  test("a proof whose answer never comes isn't waited for after a stop", async () => {
    const { place } = connected(() => new Promise(() => {}));
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 30);
    const side = { commit: "a".repeat(40), status: 200 };
    const proof = { what: "request", name: "GET /a", after: side } as const;
    const from = Date.now();
    expect(await place.prove("i1", proof, stop.signal)).toBeNull();
    expect(Date.now() - from).toBeLessThan(1_000);
  });
});
