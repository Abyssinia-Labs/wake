import { describe, expect, test } from "bun:test";
import { isRecord } from "../contract";
import { type Chrome, NoAnswer } from "./chrome";
import { photograph } from "./page";
import { ORIGIN, OTHER, pages, program } from "./test-page";
import { PUBLIC } from "./test-staging";

// Which pages become a picture, and what is left on it.
const TOKEN = `gh${"p_"}${"a1B2".repeat(9)}`;
const { all, begin, end, serve, staging } = await pages();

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
    // How the page was answered comes that way too, and of a worker only its sockets.
    const answers = await without("Network.enable", 1);
    expect(answers).toEqual({ shot: "Chrome didn't answer Network.enable", notes: [], seen: [] });
    const sockets = await without("Network.enable", 2);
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
});
