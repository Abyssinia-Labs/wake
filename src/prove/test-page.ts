// Pages of a staging for tests, each opened in this machine's own Chrome
// through Wake's proxy: what Chrome tells of a real page is the whole point.
import { afterAll, afterEach } from "bun:test";
import { type Chrome, findChrome, startChrome } from "./chrome";
import { photograph } from "./page";
import { openWay, type Way } from "./staging-proxy";
import type { PageOptions } from "./tab";
import { chromeFlags, type FakeStaging, fakeStaging } from "./test-staging";

export const program = await findChrome();
export const ORIGIN = "https://staging.example";
export const OTHER = "https://b.staging.example";

type Pages = {
  staging: FakeStaging;
  /** A Chrome, and the one way out it has. */
  begin: () => Promise<{ chrome: Chrome; way: Way }>;
  end: () => Promise<void>;
  /** The way of the Chrome that runs now, for what it refused. */
  way: () => Way | undefined;
  serve: (pages: Record<string, string>) => void;
  /** What becomes of each page, all in one Chrome at the same time. */
  all: (
    pages: Record<string, string>,
    names: string[],
    more?: Partial<PageOptions>,
  ) => Promise<Record<string, string>>;
};

/** A staging of the test file's own, closed when it ends: files share this module. */
export async function pages(): Promise<Pages> {
  const staging = await fakeStaging();
  let through: Way | undefined;
  let chrome: Chrome | undefined;
  const end = async (): Promise<void> => {
    await chrome?.close();
    through?.close();
    [through, chrome] = [undefined, undefined];
  };
  const way = (): Way | undefined => through;

  afterEach(async () => {
    await end();
    staging.reset();
  });
  afterAll(staging.stop);

  async function begin(): Promise<{ chrome: Chrome; way: Way }> {
    through = await openWay(
      new Set(["staging.example:443", "b.staging.example:443"]),
      staging.dial,
      {
        browser: true,
      },
    );
    chrome = await startChrome(program ?? "", {
      proxy: through.proxy,
      flags: chromeFlags(staging.ca),
    });
    return { chrome, way: through };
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

  async function all(
    pages: Record<string, string>,
    names: string[],
    more: Partial<PageOptions> = {},
  ): Promise<Record<string, string>> {
    serve(pages);
    const { chrome: its, way: between } = await begin();
    const done = await Promise.all(
      names.map(async (path) => {
        const o = { origin: ORIGIN, path, proxy: between.proxy, may: async () => true, ...more };
        const shot = await photograph(its, { left: () => 40_000, ...o });
        return [path, "none" in shot ? shot.none : "a picture"] as const;
      }),
    );
    return Object.fromEntries(done);
  }
  return { staging, begin, end, way, serve, all };
}
