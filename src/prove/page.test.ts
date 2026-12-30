import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { isRecord } from "../contract";
import { type Chrome, findChrome, NoAnswer, startChrome } from "./chrome";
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
      "/choice": `<select><option>One<option selected>${TOKEN}</select>`,
      "/label": `<select><option selected label="${TOKEN}">One</select>`,
      "/group": `<select size=3><optgroup label="${TOKEN}"><option>One</optgroup></select>`,
      "/beside": `<label><input type=checkbox checked> ${TOKEN}</label>`,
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
          new WebSocket("wss://socket.example/");
        </script>`,
    };
    expect(await all(pages, ["/reach"])).toEqual({ "/reach": "a picture" });
    expect(new Set(staging.seen.map((one) => one.host))).toEqual(new Set(["staging.example"]));
    for (const host of ["evil.example", "tracker.example", "socket.example"]) {
      expect(way?.refused).toContain(`${host}:443 isn't listed`);
    }
  }, 60_000);

  test("changes nothing there: only GET and HEAD go out, whatever sends them", async () => {
    const post = (path: string, more = ""): string =>
      `fetch("${path}",{method:"POST",body:"a"${more}}).catch(()=>{});`;
    const script = { headers: { "content-type": "text/javascript" } };
    const page = `<!doctype html><p>words</p><iframe name=f></iframe>
      <script type=speculationrules>{"prefetch":[{"urls":["/ahead"],"eagerness":"immediate"}],
        "prerender":[{"urls":["/ahead-page"],"eagerness":"immediate"}]}</script>
      <form id=g action=/form method=post target=f></form>
      <script>
        ${post("/post")}${post("/kept", ",keepalive:true")}
        fetch("/put",{method:"PUT"}).catch(()=>{}); fetch("/head",{method:"HEAD"}); fetch("/get");
        navigator.sendBeacon("/beacon","a"); g.submit();
        new Worker("/worker.js"); new SharedWorker("/shared.js");
        navigator.serviceWorker.register("/service.js").catch((e)=>document.title=e);
      </script>`;
    staging.answer(({ path }) => {
      const its = /^\/(\w+)\.js$/.exec(path)?.[1];
      // And one that a worker starts in turn, which a shared one can't.
      const next = its === "worker" ? 'new Worker("/workers.js")' : "";
      if (its) return new Response(`${post(`/from-${its}`)}fetch("/got-${its}");${next}`, script);
      return new Response(page, { headers: { "content-type": "text/html" } });
    });
    const { chrome: its, way: through } = await begin();
    let unsent = 0;
    const shot = await photograph(its, {
      ...{ origin: ORIGIN, path: "/orders", proxy: through.proxy },
      may: async () => true,
      left: () => 40_000,
      unsent: () => {
        unsent += 1;
      },
    });
    expect(shot).toHaveProperty("jpeg");
    const sent = staging.seen.map((one) => `${one.method} ${one.path}`);
    expect(sent.filter((one) => !/^(?:GET|HEAD) /.test(one))).toEqual([]);
    const got = [
      "HEAD /head",
      "GET /get",
      "GET /got-worker",
      "GET /got-shared",
      "GET /got-service",
      "GET /got-workers",
    ];
    for (const one of got) expect(sent).toContain(one);
    // Chrome's own, for a page nobody opened: past Wake's hand, so never.
    expect(sent.filter((one) => one.includes("ahead"))).toEqual([]);
    expect(unsent).toBe(9);
  }, 60_000);

  test("lets Chrome ask another host before a GET, and no script ask or prepare more", async () => {
    const calls = (by: string): string => `
      const other = (path, more) => fetch("${OTHER}/${by}-" + path, more).catch(() => {});
      const asks = { "access-control-request-method": "GET" };
      other("get", { headers: { authorization: "a" } });
      other("post", { method: "POST", headers: { "x-a": "1" } });
      other("options", { method: "OPTIONS" }); other("forged", { method: "OPTIONS", headers: asks });
      fetch("/${by}-own", { method: "OPTIONS", headers: asks }).catch(() => {});
      fetch("https://unlisted.example/a", { headers: { authorization: "a" } }).catch(() => {});`;
    const cors = {
      "access-control-allow-origin": ORIGIN,
      "access-control-allow-headers": "authorization, x-a",
      "access-control-allow-methods": "*",
    };
    staging.answer(({ host, path }) => {
      if (host === "b.staging.example") return new Response("ok", { headers: cors });
      if (path === "/worker.js") {
        return new Response(calls("worker"), { headers: { "content-type": "text/javascript" } });
      }
      const page = `<!doctype html><p>words</p><script>${calls("page")}new Worker("/worker.js")</script>`;
      return new Response(page, { headers: { "content-type": "text/html" } });
    });
    const { chrome: its, way: through } = await begin();
    let unsent = 0;
    const shot = await photograph(its, {
      ...{ origin: ORIGIN, path: "/orders", proxy: through.proxy },
      may: async () => true,
      left: () => 40_000,
      unsent: () => {
        unsent += 1;
      },
    });
    expect(shot).toHaveProperty("jpeg");
    const sent = staging.seen
      .filter((one) => one.host === "b.staging.example" || one.method !== "GET")
      .map((one) => `${one.method} ${one.path}`);
    const read = (by: string): string[] => [`OPTIONS /${by}-get`, `GET /${by}-get`];
    expect(sent.sort()).toEqual([...read("page"), ...read("worker")].sort());
    expect(unsent).toBe(8);
    expect(through.refused).toContain("unlisted.example:443 isn't listed");
  }, 60_000);

  test("isn't photographed once its owner took it back while it settled", async () => {
    serve({ "/orders": "<p>Orders</p>" });
    const { chrome: its, way: through } = await begin();
    const [asked, from] = [[] as string[], Date.now()];
    const send: Chrome["send"] = (method, ...more) => {
      asked.push(method);
      return its.send(method, ...more);
    };
    const shot = await photograph(
      { ...its, send },
      {
        ...{ origin: ORIGIN, path: "/orders", proxy: through.proxy },
        may: async () => Date.now() - from < 2_500,
        left: () => 40_000,
      },
    );
    expect(shot).toEqual({ none: "it was stopped" });
    expect(asked).toContain("Page.navigate");
    expect(asked).not.toContain("Page.captureScreenshot");
  }, 60_000);

  test("is none when a step fails that Wake's word depends on, and else the log says it", async () => {
    const pages = { "/orders": `<p>words</p><script>new SharedWorker("/shared.js")</script>` };
    /** What comes of it, and what was asked for, when `method` fails the `nth` time. */
    const without = async (method: string, nth: number) => {
      serve(pages);
      const { chrome: its, way: through } = await begin();
      const notes: string[] = [];
      let calls = 0;
      const send: Chrome["send"] = async (asked, ...more) => {
        if (asked === method) calls += 1;
        if (asked === method && calls === nth) throw new NoAnswer(`Chrome didn't answer ${asked}`);
        return await its.send(asked, ...more);
      };
      const o = { origin: ORIGIN, path: "/orders", proxy: through.proxy, may: async () => true };
      const note = (line: string): void => void notes.push(line);
      const shot = await photograph({ ...its, send }, { ...o, left: () => 40_000, note });
      const seen = staging.seen.map((one) => one.path);
      await end();
      staging.reset();
      return { shot: "none" in shot ? shot.none : "a picture", notes, seen };
    };
    const document = await without("DOM.enable", 1);
    expect(document).toEqual({ shot: "Chrome didn't answer DOM.enable", notes: [], seen: [] });
    const worker = await without("Fetch.enable", 2);
    expect(worker.shot).toBe("Chrome didn't answer Fetch.enable");
    expect(worker.seen).toContain("/orders");
    const sockets = await without("Network.enable", 1);
    expect(sockets.shot).toBe("a picture");
    expect(sockets.notes).toEqual(["Chrome didn't answer Network.enable"]);
  }, 60_000);

  test("keeps what is set, and none of what is typed", async () => {
    const typed = ["text", "number", "date", "search", "password", "email", "tel", "url", "time"];
    const value: Record<string, string> = { number: "4", date: "2026-01-02", time: "10:00" };
    const page = `${typed.map((one) => `<input class=typed type=${one} value="${value[one] ?? "typed"}">`).join("")}
      <input class=typed value=typed><textarea class=typed>typed</textarea><p id=e contenteditable>typed</p>
      <input class=typed type=file id=u><input type=checkbox checked id=c><input type=radio checked id=r>
      <input type=range value=80 id=s><select id=o><option>One<option selected>Two</select>
      <script>const d=new DataTransfer();d.items.add(new File(["a"],"ada.pdf"));u.files=d.files</script>`;
    serve({ "/form": page });
    const { chrome: its, way: through } = await begin();
    let session = "";
    const send: Chrome["send"] = (method, params, at, ms) => {
      if (method === "Page.navigate") session = at ?? "";
      return its.send(method, params, at, ms);
    };
    const o = { origin: ORIGIN, path: "/form", proxy: through.proxy, may: async () => true };
    const shot = await photograph({ ...its, send }, { ...o, left: () => 40_000 });
    expect(shot).toHaveProperty("jpeg");
    const expression = `JSON.stringify([[...document.querySelectorAll(".typed")].map(i=>i.value).join(""),
      e.textContent,u.files.length,c.checked,r.checked,s.value,o.value])`;
    const { result } = await its.send("Runtime.evaluate", { expression }, session);
    const now: unknown = JSON.parse(isRecord(result) ? String(result.value) : "");
    expect(now).toEqual(["", "", 0, true, true, "80", "Two"]);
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
