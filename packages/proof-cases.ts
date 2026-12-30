// What `wake:prove` may carry, and what each app must answer: the one list
// both packages are held to, so that Convex and HTTP never take the same
// proof differently. The spec's "What Wake proves".

/** Each proof for a check of `commit` against `base`, and the answer to it. */
export function proofCases(
  commit: string,
  base: string,
): readonly (readonly [proof: unknown, why: "commit" | "shape" | null])[] {
  const before = { commit: base, result: "failed", output: "Expected: 4\n\tReceived: 2" };
  const after = { commit, result: "passed" };
  const good = {
    what: "test",
    name: "src/save.test.ts > saves twice",
    detail: "bun test src/save.test.ts, 3 runs each",
    earlier: { files: [{ path: "test/numbers.ts", how: "changed" }], more: 0 },
    before,
    after,
  };
  const { detail: _detail, ...bare } = good;
  const { earlier: _earlier, ...older } = good;
  const file = (path: string, how = "removed") => ({ path, how });
  const files = (n: number) => Array.from({ length: n }, (_, i) => file(`${i}.test.ts`));
  const earlier = (over: object) => ({ ...good, earlier: { ...good.earlier, ...over } });
  return [
    [good, null],
    [bare, null],
    // One against the fix is a proof too.
    [{ ...good, before: { ...before, result: "passed" } }, null],
    [earlier({ files: [] }), null],
    [earlier({ files: files(20), more: 3 }), null],
    // Without it nobody would hear that a test was changed.
    [older, "shape"],
    [earlier({ files: files(21) }), "shape"],
    [earlier({ files: [file("a", "weakened")] }), "shape"],
    [earlier({ files: [file("")] }), "shape"],
    [earlier({ files: [file("a\nb")] }), "shape"],
    [earlier({ files: [file("x".repeat(201))] }), "shape"],
    [earlier({ files: [{ ...file("a"), why: "x" }] }), "shape"],
    [earlier({ files: "none" }), "shape"],
    [earlier({ more: -1 }), "shape"],
    [earlier({ more: 1.5 }), "shape"],
    [earlier({ more: undefined }), "shape"],
    [{ ...good, before: after, after: before }, "commit"],
    [{ ...good, after: { ...after, commit: base } }, "commit"],
    [{ ...good, after: { ...after, commit: commit.slice(0, 12) } }, "shape"],
    [{ ...good, after: { ...after, result: "skipped" } }, "shape"],
    [{ ...good, before: { ...before, output: "x".repeat(2_001) } }, "shape"],
    [{ ...good, before: { ...before, output: "a\u001b[31m" } }, "shape"],
    [{ ...good, before: { ...before, exit: 1 } }, "shape"],
    [{ ...good, before: undefined }, "shape"],
    [{ ...good, what: "picture" }, "shape"],
    [{ ...good, name: "" }, "shape"],
    [{ ...good, name: "a\nb" }, "shape"],
    [{ ...good, name: "x".repeat(201) }, "shape"],
    [{ ...good, detail: "x".repeat(121) }, "shape"],
    [{ ...good, ticket: "INC-2" }, "shape"],
    [null, "shape"],
    ["yes", "shape"],
  ];
}

/** The same for a request on staging, which an app takes on top of a test's, or answers `shape`. */
export function requestCases(
  commit: string,
  base: string,
): readonly (readonly [proof: unknown, why: "commit" | "shape" | null])[] {
  const before = { commit: base, status: 500, output: "broken\n\tat save" };
  const after = { commit, status: 200 };
  const good = {
    what: "request",
    name: "GET /api/orders?limit=1",
    detail: "asked 3 times on each version",
    before,
    after,
  };
  const { detail: _detail, before: _before, ...bare } = good;
  return [
    [good, null],
    // No staging has the version that broke any more.
    [bare, null],
    [{ ...bare, name: "HEAD /" }, null],
    // It states what came back, whatever that is.
    [{ ...good, after: { ...after, status: 503 } }, null],
    [{ ...bare, before: null }, "shape"],
    [{ ...bare, name: "POST /api/orders" }, "shape"],
    [{ ...bare, name: "GET https://staging.example/" }, "shape"],
    // To a browser these are other hosts, and no paths.
    [{ ...bare, name: "GET //staging.example/orders" }, "shape"],
    [{ ...bare, name: "GET /\\staging.example/orders" }, "shape"],
    [{ ...bare, name: "GET /orders?next=\\\\staging.example" }, "shape"],
    [{ ...bare, name: "GET /a//b" }, null],
    [{ ...bare, name: `GET /${"x".repeat(196)}` }, "shape"],
    [{ ...bare, name: "GET /a\nb" }, "shape"],
    [{ ...bare, detail: "x".repeat(121) }, "shape"],
    [{ ...bare, after: undefined }, "shape"],
    [{ ...bare, after: { ...after, status: "200" } }, "shape"],
    [{ ...bare, after: { ...after, status: 200.5 } }, "shape"],
    [{ ...bare, after: { ...after, status: 99 } }, "shape"],
    [{ ...bare, after: { ...after, status: 600 } }, "shape"],
    [{ ...bare, after: { ...after, result: "passed" } }, "shape"],
    [{ ...bare, after: { ...after, output: "x".repeat(2_001) } }, "shape"],
    [{ ...bare, after: { ...after, output: "a\u001b[31m" } }, "shape"],
    // Neither the address nor anything a test's proof has.
    [{ ...bare, origin: "https://staging.example" }, "shape"],
    [{ ...bare, earlier: { files: [], more: 0 } }, "shape"],
    [{ ...bare, after: { ...after, commit: base } }, "commit"],
    [{ ...good, before: after, after: before }, "commit"],
  ];
}

/** And for a page of staging, whose pictures the app took before it and named `after` and `before`. */
export function pictureCases(
  commit: string,
  base: string,
  ids: { before: string; after: string } = { before: "picture-1", after: "picture-2" },
): readonly (readonly [proof: unknown, why: "commit" | "shape" | null])[] {
  const before = { commit: base, picture: ids.before };
  const after = { commit, picture: ids.after };
  const good = { what: "picture", name: "/orders", detail: "1280 by 800", before, after };
  const { detail: _detail, before: _before, ...bare } = good;
  return [
    [good, null],
    [bare, null],
    [{ ...bare, before: null }, "shape"],
    // One picture can't show both versions.
    [{ ...good, before: { ...before, picture: ids.after } }, "shape"],
    [{ ...bare, name: "orders" }, "shape"],
    [{ ...bare, name: "GET /orders" }, "shape"],
    [{ ...bare, name: "//staging.example/orders" }, "shape"],
    [{ ...bare, name: "/a\\b" }, "shape"],
    [{ ...bare, name: `/${"x".repeat(200)}` }, "shape"],
    [{ ...bare, detail: "x".repeat(121) }, "shape"],
    [{ ...bare, after: undefined }, "shape"],
    [{ ...bare, after: { ...after, picture: "" } }, "shape"],
    [{ ...bare, after: { ...after, picture: "a b" } }, "shape"],
    [{ ...bare, after: { ...after, picture: "x".repeat(129) } }, "shape"],
    [{ ...bare, after: { ...after, url: "https://elsewhere.example/a.jpg" } }, "shape"],
    [{ ...bare, after: { ...after, commit: base } }, "commit"],
    [{ ...good, before: after, after: before }, "commit"],
  ];
}

/** Bytes an app takes for a picture, and those it doesn't. */
export function pictureBytes(length = 64): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(length);
  all.set([0xff, 0xd8, 0xff]);
  all.set([0xff, 0xd9], length - 2);
  return all;
}
export const NOT_PICTURES: readonly Uint8Array<ArrayBuffer>[] = [
  new Uint8Array(),
  new TextEncoder().encode("<svg onload='alert(1)'></svg>"),
  // Cut short on its way.
  pictureBytes().slice(0, 40),
  pictureBytes(1024 * 1024 + 1),
];
