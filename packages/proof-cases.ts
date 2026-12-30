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
