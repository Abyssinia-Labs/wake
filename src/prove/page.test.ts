import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { type Chrome, findChrome, startChrome } from "./chrome";
import { type PageOptions, photograph } from "./page";
import { openWay, type Way } from "./staging-proxy";
import { chromeFlags, fakeStaging, PUBLIC } from "./test-staging";

// Real pages in the real thing: what Chrome tells of a page is the whole point.
const program = await findChrome();
const staging = await fakeStaging();
const ORIGIN = "https://staging.example";
const OTHER = "https://b.staging.example";
const TOKEN = `gh${"p_"}${"a1B2".repeat(9)}`;

let way: Way | undefined;
let chrome: Chrome | undefined;
const end = async (): Promise<void> => {
  await chrome?.close();
  way?.close();
  [way, chrome] = [undefined, undefined];
};
afterEach(async () => {
  await end();
  staging.reset();
});
afterAll(staging.stop);

async function begin(): Promise<{ chrome: Chrome; way: Way }> {
  way = await openWay(new Set(["staging.example:443", "b.staging.example:443"]), staging.dial, {
    browser: true,
  });
  chrome = await startChrome(program ?? "", {
    proxy: way.proxy,
    flags: chromeFlags(staging.ca),
  });
  return { chrome, way };
}

function serve(pages: Record<string, string>): void {
  staging.answer(({ host, path }) => {
    const page = pages[`${host}${path}`] ?? pages[path];
    if (page === undefined) return new Response("", { status: 404 });
    if (path.endsWith(".pdf")) {
      return new Response(page, { headers: { "content-type": "application/pdf" } });
    }
    return new Response(`<!doctype html><meta charset=utf-8>${page}`, {
      headers: { "content-type": "text/html" },
    });
  });
}

/** A document whose one line is `text`, as small as Chrome takes it. */
function pdf(text: string): string {
  const drawn = `BT /F1 12 Tf 10 100 Td (${text}) Tj ET`;
  return `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length ${drawn.length}>>stream
${drawn}
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>`;
}

/** What becomes of each page, all in one Chrome at the same time. */
async function all(
  pages: Record<string, string>,
  names: string[],
  more: Partial<PageOptions> = {},
): Promise<Record<string, string>> {
  serve(pages);
  const { chrome: its, way: through } = await begin();
  const done = await Promise.all(
    names.map(async (path) => {
      const o = { origin: ORIGIN, path, proxy: through.proxy, may: async () => true, ...more };
      const shot = await photograph(its, { left: () => 40_000, ...o });
      return [path, "none" in shot ? shot.none : "a picture"] as const;
    }),
  );
  return Object.fromEntries(done);
}

const shadow = (mode: string, html: string): string =>
  `<div id=h></div><script>h.attachShadow({mode:"${mode}"}).innerHTML=${JSON.stringify(html)}</script>`;

describe.skipIf(program === null)("a page of staging", () => {
  test("is a picture when nothing on it has to be hidden", async () => {
    serve({ "/orders": "<h1>Orders</h1><button>Save</button><input value='typed'>" });
    const { chrome: its, way: through } = await begin();
    const shot = await photograph(its, {
      origin: ORIGIN,
      path: "/orders",
      proxy: through.proxy,
      may: async () => true,
      left: () => 40_000,
    });
    if ("none" in shot) throw new Error(shot.none);
    expect([...shot.jpeg.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    expect(shot.jpeg.length).toBeLessThan(1024 * 1024);
    expect(staging.dialled.every((one) => one === PUBLIC)).toBe(true);
  }, 60_000);

  test("is none when a secret shows, wherever it is", async () => {
    const plain = `<p>${TOKEN}</p>`;
    const pages: Record<string, string> = {
      "/plain": plain,
      "/frame": `<iframe src="/plain"></iframe>`,
      "/other": `<iframe src="${OTHER}/plain"></iframe>`,
      "/nested": `<iframe src="${OTHER}/back"></iframe>`,
      "/back": `<iframe src="${ORIGIN}/plain"></iframe>`,
      "/object": `<object data="/plain" type="text/html"></object>`,
      "/open": shadow("open", plain),
      "/closed": shadow("closed", plain),
      "/closed-frame": shadow("closed", `<iframe src="${OTHER}/plain"></iframe>`),
      "/before": `<style>p::before{content:"${TOKEN}"}</style><p>x</p>`,
      "/split": `<p><b>${TOKEN.slice(0, 9)}</b>${TOKEN.slice(9)}</p>`,
      "/wrapped": `<p style="width:60px;word-break:break-all"><b>${TOKEN.slice(0, 12)}</b><i>${TOKEN.slice(12)}</i></p>`,
      "/capitals": `<p style="text-transform:uppercase">${TOKEN}</p>`,
      "/placeholder": `<input placeholder="${TOKEN}">`,
      "/button": `<input type=button value="${TOKEN}">`,
      "/svg": `<svg width=400 height=40><text y=20>${TOKEN}</text></svg>`,
      "/late": `<p id=a></p><script>setTimeout(()=>{a.textContent="${TOKEN}"},1500)</script>`,
    };
    const names = Object.keys(pages);
    const said = await all(pages, names);
    expect(names.filter((one) => said[one] !== "the page shows a token")).toEqual([]);
  }, 90_000);

  test("is none when a part of it can't be read, or it is somewhere else", async () => {
    const pages = {
      "/a.pdf": pdf(TOKEN),
      "/embed": `<p>words</p><embed src="/a.pdf" type="application/pdf" width=400 height=300>`,
      "/framed": `<p>words</p><iframe src="/a.pdf" width=400 height=300></iframe>`,
      "/plain": "<p>words</p>",
      "/away": `<script>location.href="${OTHER}/plain"</script>`,
    };
    const said = await all(pages, ["/a.pdf", "/embed", "/framed", "/away"]);
    for (const one of ["/a.pdf", "/embed", "/framed"]) expect(said[one]).toContain("can't be read");
    expect(said["/away"]).toBe("the page went on to another address");
  }, 60_000);

  test("reaches nothing but what is listed, by no way", async () => {
    staging.names.set("inside.example", ["10.0.0.1"]);
    const pages = {
      "/reach": `<p>words</p><link rel=dns-prefetch href="//lookup.example">
        <img src="https://evil.example/a"><img src="http://127.0.0.1:9/">
        <script>
          fetch("https://staging.example/other"); fetch("https://tracker.example/x").catch(()=>{});
          new WebSocket("wss://socket.example/"); navigator.sendBeacon("https://beacon.example/", "a");
        </script>`,
    };
    expect(await all(pages, ["/reach"])).toEqual({ "/reach": "a picture" });
    expect(new Set(staging.seen.map((one) => one.host))).toEqual(new Set(["staging.example"]));
    for (const host of ["evil.example", "tracker.example", "socket.example", "beacon.example"]) {
      expect(way?.refused).toContain(`${host}:443 isn't listed`);
    }
  }, 60_000);

  test("asks for nothing any more once its owner took it back", async () => {
    let asked = 0;
    const may = async (): Promise<boolean> => {
      asked += 1;
      return asked <= 2;
    };
    await all({ "/first": `<img src="/a"><img src="/b"><p>words</p>` }, ["/first"], { may });
    expect(staging.seen.map((one) => one.path)).toEqual(["/first"]);
  }, 60_000);

  test("gives the service token to its own address alone, and shows no picture with it", async () => {
    const access = { id: "an-id-of-a-token", secret: "the-secret-of-the-token" };
    const pages = {
      "/a": `<p>words</p><img src="${OTHER}/pixel"><img src="/own">`,
      "/echo": `<p>${access.id}</p>`,
    };
    // One page for each Chrome, as Wake does it: a tab behind another may never be drawn.
    expect(await all(pages, ["/a"], { access })).toEqual({ "/a": "a picture" });
    await end();
    expect(await all(pages, ["/echo"], { access })).toEqual({
      "/echo": "the page shows Wake's own service token",
    });
    const of = (host: string): (string | null)[] =>
      staging.seen
        .filter((one) => one.host === host)
        .map((one) => one.headers.get("cf-access-client-secret"));
    expect(new Set(of("staging.example"))).toEqual(new Set([access.secret]));
    expect(of("b.staging.example")).toEqual([null]);
  }, 60_000);
});
