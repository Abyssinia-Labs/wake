// The one way to staging (staging-proxy.ts, addresses.ts, ask-staging.ts):
// to a host its owner listed, at a public address, and at no hop elsewhere.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { isPublic } from "./addresses";
import { type Answered, type Ask, ask } from "./ask-staging";
import { openWay, type Way } from "./staging-proxy";
import { type FakeStaging, fakeStaging, PUBLIC } from "./test-staging";

let staging: FakeStaging;
let way: Way;
beforeAll(async () => {
  staging = await fakeStaging();
});
beforeEach(async () => {
  way?.close();
  staging.reset();
  staging.answer(({ path }) => new Response(`at ${path}`));
  way = await openWay(new Set(["staging.example:443", "b.staging.example:443"]), staging.dial);
});
afterAll(async () => {
  way.close();
  await staging.stop();
});

const get = (path: string, over: Partial<Ask> = {}): Promise<Answered | { none: string }> =>
  ask(
    { method: "GET", path },
    {
      origin: "https://staging.example",
      proxy: way.proxy,
      may: async () => true,
      left: () => 5_000,
      ca: staging.ca,
      ...over,
    },
  );

test("only an address the public internet routes is public", () => {
  for (const one of ["1.1.1.1", PUBLIC, "172.32.0.1", "2606:4700::1111", "2001:4860:4860::8888"]) {
    expect([one, isPublic(one)]).toEqual([one, true]);
  }
  for (const one of [
    ...["0.0.0.0", "10.1.1.1", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1"],
    ...["172.31.255.255", "192.168.1.1", "198.18.0.1", "224.0.0.1", "240.0.0.1", "255.255.255.255"],
    ...["::", "::1", "::ffff:10.0.0.1", "::ffff:1.1.1.1", "64:ff9b::a00:1", "2002:a00:1::"],
    ...["2001:db8::1", "fc00::1", "fd00::1", "fe80::1", "fe80::1%en0", "ff02::1"],
    ...["", "staging.example", "0x7f.1", "1.1.1.1:80"],
  ]) {
    expect([one, isPublic(one)]).toEqual([one, false]);
  }
});

describe("a request", () => {
  test("goes to a listed host, to the address that was looked at, and brings nothing of its own", async () => {
    expect(await get("/a?b=1")).toMatchObject({ status: 200, text: "at /a?b=1", cached: false });
    expect(staging.dialled).toEqual([PUBLIC]);
    const [one] = staging.seen;
    expect(one?.host).toBe("staging.example");
    expect([...(one?.headers.keys() ?? [])].sort()).toEqual([
      "accept",
      "accept-encoding",
      "host",
      "user-agent",
    ]);
    expect(one?.headers.get("user-agent")).toBe("wake");
  });

  test("never reaches a host that isn't listed, or one that leads into a network", async () => {
    const none = { none: "it couldn't be reached" };
    expect(await get("/", { origin: "https://c.staging.example" })).toEqual(none);
    expect(await get("/", { origin: "https://staging.example:8443" })).toEqual(none);
    staging.names.set("staging.example", ["10.0.0.1"]);
    expect(await get("/")).toEqual(none);
    // One public address beside a private one is no better: which it would take is chance.
    staging.names.set("staging.example", [PUBLIC, "169.254.169.254"]);
    expect(await get("/")).toEqual(none);
    staging.names.set("staging.example", []);
    expect(await get("/")).toEqual(none);
    expect(staging.dialled).toEqual([]);
    expect(staging.seen).toEqual([]);
    expect(way.refused).toEqual([
      "c.staging.example:443 isn't listed",
      "staging.example:8443 isn't listed",
      "staging.example leads to an address inside a network",
      "staging.example leads to an address inside a network",
      "staging.example has no address",
    ]);
  });

  test("takes the IPv4 address where a name has both, in either order", async () => {
    staging.names.set("staging.example", ["2606:4700::1111", PUBLIC]);
    await get("/");
    staging.names.set("staging.example", ["2606:4700::1111"]);
    await get("/");
    expect(staging.dialled).toEqual([PUBLIC, "2606:4700::1111"]);
  });

  test("looks the name up again each time, so one that changes between two is refused", async () => {
    expect(await get("/")).toMatchObject({ status: 200 });
    staging.names.set("staging.example", ["192.168.1.1"]);
    expect(await get("/")).toEqual({ none: "it couldn't be reached" });
    expect(staging.dialled).toEqual([PUBLIC]);
  });

  test("isn't made for anybody else on this machine, nor to a certificate nobody vouches for", async () => {
    const stranger = way.proxy.replace(/wake:[^@]+@/, "wake:guess@");
    expect(await get("/", { proxy: stranger })).toEqual({ none: "it couldn't be reached" });
    expect(await get("/", { proxy: way.proxy.replace(/wake:[^@]+@/, "") })).toHaveProperty("none");
    expect(staging.dialled).toEqual([]);
    expect(
      await ask(
        { method: "GET", path: "/" },
        {
          origin: "https://staging.example",
          proxy: way.proxy,
          may: async () => true,
          left: () => 5_000,
        },
      ),
    ).toEqual({ none: "it couldn't be reached" });
    expect(staging.seen).toEqual([]);
  });
});

describe("a redirect", () => {
  const access = { id: "client-id.access", secret: "not-a-real-secret" };

  test("is followed on the same address only, and a listed one beside it is another", async () => {
    const to = (location: string) =>
      staging.answer(({ path }) =>
        path === "/from"
          ? new Response(null, { status: 302, headers: { location } })
          : new Response("there"),
      );
    to("/to");
    expect(await get("/from", { access })).toMatchObject({ status: 200, text: "there" });
    expect(staging.seen.map((one) => one.headers.get("cf-access-client-secret"))).toEqual([
      access.secret,
      access.secret,
    ]);
    for (const away of [
      "https://b.staging.example/to",
      "http://staging.example/to",
      "https://staging.example:8443/to",
      "//elsewhere.example/to",
      "http://169.254.169.254/latest",
      "file:///etc/passwd",
    ]) {
      staging.seen.length = 0;
      to(away);
      expect(await get("/from", { access })).toEqual({ none: "it sends on to another address" });
      expect(staging.seen.map((one) => one.path)).toEqual(["/from"]);
    }
  });

  test("that never ends, or leads to nothing, ends the request", async () => {
    staging.answer(() => new Response(null, { status: 307, headers: { location: "/again" } }));
    expect(await get("/from")).toEqual({ none: "it sends on and on" });
    expect(staging.seen).toHaveLength(6);
    staging.answer(() => new Response(null, { status: 302, headers: { location: "https://" } }));
    expect(await get("/from")).toEqual({ none: "it sends on to no address" });
  });
});

test("an answer is read up to a limit, also one that unpacks to much more", async () => {
  const much = "x".repeat(20 * 1024 * 1024);
  staging.answer(
    () => new Response(Bun.gzipSync(much), { headers: { "content-encoding": "gzip" } }),
  );
  const answered = await get("/");
  // Without a space in it, all of it is the piece that was cut.
  expect(answered).toMatchObject({ status: 200, text: "" });
  staging.answer(() => new Response(`${"word ".repeat(300_000)}`));
  const words = await get("/");
  expect("text" in words && words.text?.length).toBe(1024 * 1024 - 1);
  expect("text" in words && words.text?.endsWith("word ")).toBe(true);
});

test("what isn't text is none, whatever it calls itself", async () => {
  const label = { headers: { "content-type": "text/plain; charset=utf-8" } };
  const as = async (body: string | Uint8Array<ArrayBuffer>) => {
    staging.answer(() => new Response(body, label));
    const answered = await get("/");
    return "text" in answered ? answered.text : answered.none;
  };
  expect(await as(new Uint8Array([0x47, 0x49, 0x46, 0xff, 0xfe, 0x80]))).toBeNull();
  expect(await as("a\0b")).toBeNull();
  expect(await as(`${"\u0001\u0002".repeat(20)} words`)).toBeNull();
  expect(
    await as("\u00e4 line\n\tand a\u001b[31m colour, in a text that is long enough\r\n".repeat(3)),
  ).toContain("line");
  // The cut goes through a character here, which is no fault of the text.
  const long = await as(`x${"\u00e4\u00e4\u00e4 ".repeat(200_000)}`);
  expect(long).toEndWith("\u00e4\u00e4\u00e4 ");
});

test("an answer from a cache is known by its age, or by what the cache writes beside it", async () => {
  for (const [headers, cached] of [
    [{}, false],
    [{ age: "0" }, false],
    [{ "cf-cache-status": "MISS" }, false],
    [{ age: "12" }, true],
    [{ age: "soon" }, true],
    [{ "cf-cache-status": "HIT" }, true],
    [{ "x-cache": "Hit from cloudfront" }, true],
  ] as const) {
    staging.answer(() => new Response("x", { headers }));
    expect([headers, await get("/")]).toMatchObject([headers, { cached }]);
  }
});

test("each hop is asked for first, so one taken back in between isn't followed", async () => {
  let asked = 0;
  staging.answer(() => new Response(null, { status: 302, headers: { location: "/next" } }));
  const may = async () => ++asked < 3;
  expect(await get("/from", { may })).toEqual({ none: "it was stopped" });
  expect(staging.seen.map((one) => one.path)).toEqual(["/from", "/next"]);
});

test("one that hangs ends with the time that is left, and one stopped at once", async () => {
  staging.answer(() => new Promise<Response>(() => {}));
  expect(await get("/", { left: () => 300 })).toEqual({ none: "it didn't answer in time" });
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 50);
  expect(await get("/", { signal: stop.signal })).toHaveProperty("none");
});
