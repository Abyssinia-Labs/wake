import { expect, test } from "bun:test";
import { checkApp } from "./commands/check";

test("an app that doesn't serve discovery fails at the first probe, and nothing else is tried", async () => {
  const seen: string[] = [];
  const fetcher = (async (url: string | URL | Request) => {
    seen.push(String(url));
    return new Response("not here", { status: 404 });
  }) as typeof fetch;
  const probes = await checkApp("app.example.com", fetcher);
  expect(probes).toEqual([
    { what: "Discovery", ok: false, detail: expect.stringContaining("404") },
  ]);
  expect(seen).toEqual(["https://app.example.com/.well-known/wake"]);
});

test("discovery that points at plain http elsewhere fails", async () => {
  const fetcher = (async () =>
    Response.json({
      version: "wake/v1",
      convexUrl: "http://c.example.com",
      httpBase: "https://h",
    })) as unknown as typeof fetch;
  const [first] = await checkApp("app.example.com", fetcher);
  expect(first?.ok).toBe(false);
});

// The server's review: pair, watch and forget now answer 429 past a rate
// limit, which check reported as a wrong answer.
test("a 429 reads as the app's rate limit, not a wrong answer", async () => {
  const { expectStatus } = await import("./commands/check-probe");
  const probe = await expectStatus(
    "Pair refuses a body of the wrong shape: 400 invalid_body",
    async () => new Response(JSON.stringify({ error: "rate_limited" }), { status: 429 }),
    400,
    "invalid_body",
  );
  expect(probe.ok).toBe(false);
  expect(probe.detail).toContain("rate-limited (429)");
});

test("over HTTP, an app may leave the merges out, and may not answer them to anybody", async () => {
  const { httpProbes } = await import("./commands/check-http");
  const unpaired = () => Response.json({ error: "unpaired" }, { status: 401 });
  const absent = () => new Response("", { status: 404 });
  const probed = async (list: () => Response, merged = list) => {
    const fetcher = (async (url: string | URL | Request) =>
      String(url).endsWith("/merges")
        ? list()
        : String(url).endsWith("/merged")
          ? merged()
          : unpaired()) as typeof fetch;
    const probes = await httpProbes("https://acme.dev", "ak_nobody", fetcher);
    return probes.filter((one) => one.what.startsWith("merge")).map((one) => one.ok);
  };
  expect(await probed(unpaired)).toEqual([true, true]);
  expect(await probed(absent)).toEqual([true, true]);
  // One without the other is no way to merge anything: the missing one fails.
  expect(await probed(unpaired, absent)).toEqual([true, false]);
  expect(await probed(absent, unpaired)).toEqual([false, true]);
  expect(await probed(() => Response.json([]))).toEqual([false, false]);
});
