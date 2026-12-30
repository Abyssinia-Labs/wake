import { describe, expect, test } from "bun:test";
import { photograph } from "./page";
import { ORIGIN, OTHER, pages, program } from "./test-page";

// What a page of staging, its frames and its workers may ask for.
const { all, begin, end, staging, way } = await pages();

describe.skipIf(program === null)("a page of staging", () => {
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
      expect(way()?.refused).toContain(`${host}:443 isn't listed`);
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
