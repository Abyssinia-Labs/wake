import { expect, test } from "bun:test";
import type { PairedApp } from "./config";
import type { Summons } from "./contract";
import { connectHttpPlace, type HttpPlaceDeps } from "./http-place";
import type { LivePlace, PlaceEvents } from "./place";

const app: PairedApp = {
  domain: "acme.dev",
  app: "acme",
  agent: { id: "a1", name: "Claude" },
  transport: "http",
  httpBase: "https://api.acme.dev/",
  pairedAt: 1,
};
const summons: Summons = {
  id: "s1",
  app: "acme",
  kind: "assigned",
  target: { kind: "ticket", ref: "ACME-1", url: "https://acme.dev/t/ACME-1" },
  at: 1,
};

type Call = {
  url: string;
  method: string;
  auth: string | null;
  accept: string | null;
  body?: unknown;
};

function server(answer: (call: Call) => Response): { calls: Call[]; deps: HttpPlaceDeps } {
  const calls: Call[] = [];
  const fake = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    const call: Call = {
      url: String(input),
      method: init?.method ?? "GET",
      auth: headers.get("authorization"),
      accept: headers.get("accept"),
      ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) } : {}),
    };
    calls.push(call);
    return answer(call);
  };
  return {
    calls,
    deps: { fetch: fake as typeof fetch, sleep: () => new Promise((r) => setTimeout(r, 1)) },
  };
}

const stream = (text: string): Response =>
  new Response(
    new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode(text));
        c.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );

function listen(deps: HttpPlaceDeps, extra: Partial<PlaceEvents> = {}) {
  const lists: Summons[][] = [];
  const unpaired: string[] = [];
  let live: LivePlace | undefined;
  const done = new Promise<void>((resolve) => {
    live = connectHttpPlace(
      app,
      "ak_secret",
      {
        onList: (_, s) => {
          lists.push(s);
          resolve();
        },
        onUnpaired: (d) => {
          unpaired.push(d);
          resolve();
        },
        note: () => undefined,
        ...extra,
      },
      "acme.dev/claude",
      deps,
    );
  });
  return {
    lists,
    unpaired,
    done,
    close: () => live?.close(),
    place: () => live?.place,
    merges: () => live?.merges,
  };
}

test("the pending stream lists summonses, with the key as a bearer token", async () => {
  const { calls, deps } = server(() =>
    stream(`: ping\n\nevent: pending\ndata: ${JSON.stringify([summons])}\n\n`),
  );
  const run = listen(deps);
  await run.done;
  await run.close();
  expect(run.lists[0]).toEqual([summons]);
  expect(calls[0]).toMatchObject({
    url: "https://api.acme.dev/wake/v1/pending?incidents=1",
    auth: "Bearer ak_secret",
    accept: "text/event-stream",
  });
});

test("claim, started, waiting and finish are POSTs; started and waiting may be missing", async () => {
  let serves = true;
  const { calls, deps } = server((call) => {
    if (call.url.endsWith("/claim")) {
      return Response.json({ claimed: true, run: { prompt: "Read ACME-1." } });
    }
    if (call.url.endsWith("/started")) return new Response(null, { status: 404 });
    if (call.url.endsWith("/waiting")) return new Response(null, { status: serves ? 204 : 404 });
    if (call.url.endsWith("/finish")) return new Response(null, { status: 204 });
    return stream(`event: pending\ndata: []\n\n`);
  });
  const run = listen(deps);
  await run.done;
  const place = run.place();
  expect(await place?.claim("s1")).toEqual({ claimed: true, run: { prompt: "Read ACME-1." } });
  expect(await place?.started("s1", { name: "amber-heron", tool: "claude" })).toBe(false);
  expect(await place?.waiting("s1", true)).toBe(true);
  serves = false;
  expect(await place?.waiting("s1", false)).toBe(false);
  await place?.finish({ id: "s1", outcome: "done" });
  await run.close();
  const posts = calls.filter((c) => c.method === "POST");
  expect(posts.map((c) => [c.url.split("/").pop(), c.body])).toEqual([
    ["claim", { id: "s1" }],
    ["started", { id: "s1", run: { name: "amber-heron", tool: "claude" } }],
    ["waiting", { id: "s1", waiting: true }],
    ["waiting", { id: "s1", waiting: false }],
    ["finish", { id: "s1", outcome: "done" }],
  ]);
});

test("a proof goes to `prove`, whose answer is read; an app without it says nothing", async () => {
  const answers = [
    Response.json({ taken: true }),
    Response.json({ taken: false, why: "over" }),
    new Response(null, { status: 404 }),
    Response.json("fine"),
  ];
  const { calls, deps } = server((call) =>
    call.url.endsWith("/prove")
      ? (answers.shift() ?? new Response(null, { status: 500 }))
      : stream(`event: pending\ndata: []\n\n`),
  );
  const run = listen(deps);
  await run.done;
  const side = { commit: "a".repeat(40), result: "failed" } as const;
  const earlier = { files: [], more: 0 };
  const proof = {
    what: "test",
    name: "a.test.ts > a",
    earlier,
    before: side,
    after: side,
  } as const;
  const place = run.place();
  expect(await place?.prove("s1", proof)).toEqual({ taken: true });
  expect(await place?.prove("s1", proof)).toEqual({ taken: false, why: "over" });
  for (let i = 0; i < 3; i += 1) expect(await place?.prove("s1", proof)).toBeNull();
  await run.close();
  const sent = calls.find((one) => one.url.endsWith("/prove"));
  expect([sent?.method, sent?.body]).toEqual(["POST", { id: "s1", proof }]);
});

test("a key that opens nothing unpairs the place once, and listening stops", async () => {
  const { calls, deps } = server(() => Response.json({ error: "unpaired" }, { status: 401 }));
  const run = listen(deps);
  await run.done;
  await new Promise((r) => setTimeout(r, 20));
  expect(run.unpaired).toEqual(["acme.dev/claude"]);
  expect(calls).toHaveLength(1);
  expect(await run.place()?.claim("s1")).toEqual({ claimed: false });
});

test("a list answered instead of a stream is still used", async () => {
  const { deps } = server(() => Response.json([summons]));
  const run = listen(deps);
  await run.done;
  await run.close();
  expect(run.lists[0]).toEqual([summons]);
});

// The PR 81 review, point 4: only a Wake that says it takes incidents is handed one.
test("an incident is asked for by name, on the list and at the claim; nothing else is", async () => {
  const fix = {
    ...summons,
    id: "i1",
    kind: "incident",
    repo: "acme/widgets",
    branch: "inc-1",
    commit: "a".repeat(40),
  };
  const { calls, deps } = server((call) =>
    call.url.endsWith("/claim")
      ? Response.json({ claimed: false })
      : stream(`event: pending\ndata: ${JSON.stringify([fix, summons])}\n\n`),
  );
  const run = listen(deps);
  await run.done;
  await run.place()?.claim("i1");
  await run.place()?.claim("s1");
  await run.close();
  expect(calls.filter((c) => c.method === "POST").map((c) => c.body)).toEqual([
    { id: "i1", incidents: true },
    { id: "s1" },
  ]);
});

test("the live fixes are a GET with the same key, and what became of one a POST", async () => {
  const outcome = { merged: false, why: "closed" } as const;
  const fix = { id: "f1", pull: 12, head: "a".repeat(40) };
  const { calls, deps } = server((call) => {
    if (call.url.endsWith("/merges")) return Response.json([{ id: "f1" }]);
    if (call.url.endsWith("/merged")) return Response.json({ taken: true });
    return stream(`event: pending\ndata: ${JSON.stringify([summons])}\n\n`);
  });
  const run = listen(deps);
  await run.done;
  // Connecting alone asks for none: only a machine that may merge does.
  expect(calls.some((call) => call.url.includes("/merge"))).toBe(false);
  const heard = new Promise((resolve) => run.merges()?.watch(resolve, () => undefined));
  expect(await heard).toEqual([{ id: "f1" }]);
  expect(await run.merges()?.tell(fix, outcome)).toBe(true);
  await run.close();
  const [listed, told] = ["/merges", "/merged"].map((end) =>
    calls.find((call) => call.url === `https://api.acme.dev/wake/v1${end}`),
  );
  expect(listed).toMatchObject({ method: "GET", auth: "Bearer ak_secret" });
  expect(told).toMatchObject({
    method: "POST",
    auth: "Bearer ak_secret",
    body: { ...fix, outcome },
  });
});

// The third PR 88 review: a cache answered with the list from before the fix was withdrawn.
test("the list right before a merge is never a cache's", async () => {
  const cache = new Map<string, string>();
  let listed = JSON.stringify([{ id: "f1" }]);
  let age: string | null = null;
  const asked: (RequestInit | undefined)[] = [];
  const { deps } = server(() => stream(`event: pending\ndata: []\n\n`));
  const run = listen({
    ...deps,
    fetch: (async (input: string, init?: RequestInit) => {
      if (!input.includes("/merges")) return await deps.fetch(input, init);
      asked.push(init);
      const body = cache.get(input) ?? listed;
      cache.set(input, body);
      return new Response(body, { headers: age === null ? {} : { age } });
    }) as typeof fetch,
  });
  await run.done;
  expect(await run.merges()?.list()).toEqual([{ id: "f1" }]);
  listed = "[]";
  expect(await run.merges()?.list()).toEqual([]);
  expect(asked[1]).toMatchObject({ cache: "no-store", headers: { "cache-control": "no-cache" } });
  age = "0";
  expect(await run.merges()?.list()).toEqual([]);
  for (age of ["5", "1, 2"]) await expect(run.merges()?.list()).rejects.toThrow("cache");
  await run.close();
});

test("a proof on its way ends with the signal it was sent with", async () => {
  const stop = new AbortController();
  let heard: AbortSignal | null | undefined;
  const { deps } = server(() => stream(`event: pending\ndata: []\n\n`));
  const run = listen({
    ...deps,
    fetch: (async (input: string, init?: RequestInit) => {
      if (!input.endsWith("/prove")) return await deps.fetch(input, init);
      heard = init?.signal;
      stop.abort();
      init?.signal?.throwIfAborted();
      return Response.json({ taken: true });
    }) as typeof fetch,
  });
  await run.done;
  const side = { commit: "a".repeat(40), status: 200 };
  const proof = { what: "request", name: "GET /a", after: side } as const;
  expect(await run.place()?.prove("s1", proof, stop.signal)).toBeNull();
  expect(heard?.aborted).toBe(true);
  await run.close();
});
