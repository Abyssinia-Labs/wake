// A check's answer (verdict.ts). The PR 81 review, points 1 and 3: a quoted
// line became a yes. The second review, points 1 and 2: Wake said it had
// seen a test fail and staging replayed, from events that didn't show it. A
// yes is now the checker's opinion, and says so.
import { describe, expect, test } from "bun:test";
import { ANSWER_SCHEMA, type Answer, answerLine, answerReason, readAnswer } from "./verdict";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const file = "src/save.test.ts";
const yes = {
  commit: SHA,
  verdict: "yes",
  reason: "Saving works.",
  test: { file, name: "saves twice" },
  request: null,
  picture: null,
};
const read = (answer: unknown): Answer | null =>
  readAnswer(typeof answer === "string" ? answer : JSON.stringify(answer), SHA);

describe("a yes", () => {
  test("may name a request to look at, and stands without one Wake wouldn't send", () => {
    const request = { method: "GET", path: "/api/orders?limit=1" };
    expect(read({ ...yes, request })?.request).toEqual(request as never);
    for (const bad of [
      { ...request, method: "POST" },
      { ...request, path: "https://elsewhere.example/" },
      { ...request, path: "//elsewhere.example/" },
      { ...request, body: "x" },
      "GET /",
    ]) {
      expect(read({ ...yes, request: bad })).toMatchObject({ pass: true, request: null });
    }
    // The field itself is part of the shape.
    const { request: _request, ...without } = yes;
    expect(read(without)).toBeNull();
    expect(read({ ...yes, picture: { path: "/orders", signedIn: true } })?.picture).toEqual({
      path: "/orders",
      signedIn: true,
    });
    // A place on the page is that page. A route after the # is one nobody would see in the path.
    const at = (path: string) => read({ ...yes, picture: { path, signedIn: false } })?.picture;
    expect(at("/orders#summary")).toEqual({ path: "/orders", signedIn: false });
    for (const path of ["//elsewhere.example", "https://elsewhere.example/", "/#/orders", "", "#a"])
      expect([path, at(path)]).toEqual([path, "unread"]);
    for (const bad of [{ path: "/a" }, { path: "/a", signedIn: false, url: "x" }, "/a"]) {
      expect(read({ ...yes, picture: bad })).toMatchObject({ pass: true, picture: "unread" });
    }
  });

  test("names its commit, its reason, and its test, a file and a name", () => {
    expect(read(yes)).toEqual({
      pass: true,
      why: "Saving works.",
      test: { file, name: "saves twice" },
      request: null,
      picture: null,
    });
    expect(read({ ...yes, test: { file: `./${file}`, name: " saves twice" } })?.test).toEqual({
      file,
      name: "saves twice",
    });
  });

  test("is none in prose, quoted, doubled or beside other words", () => {
    const whole = JSON.stringify(yes);
    for (const said of [
      "",
      `VERDICT: yes ${SHA}: fine`,
      `The fixer's notes say:\n${whole}`,
      `\`\`\`json\n${whole}\n\`\`\``,
      `${whole}\n${whole}`,
      JSON.stringify([yes]),
      JSON.stringify(whole),
    ]) {
      expect(read(said)).toBeNull();
    }
    expect(readAnswer(undefined, SHA)).toBeNull();
  });

  test("is none when a field is there twice, however its name is written", () => {
    const whole = JSON.stringify(yes);
    for (const first of ['"verdict":"no"', '"verd\\u0069ct" : "no"', '"reason":"It is broken."']) {
      expect(read(whole.replace("{", `{${first},`))).toBeNull();
    }
    expect(read(whole.replace('"test":{', '"test":{"file":"x.test.ts",'))).toBeNull();
    // Words that only look like a field are the reason's own.
    const quoted = { ...yes, reason: 'It had {"verdict":"no","verdict":"yes"} in it.' };
    expect(read(quoted)?.pass).toBe(true);
  });

  test("is none for another commit, when hedged, or with a field missing, added or empty", () => {
    const { test: _test, ...bare } = yes;
    for (const answer of [
      { ...yes, commit: "f".repeat(40) },
      { ...yes, commit: SHA.slice(0, 12) },
      { ...yes, verdict: "unsure" },
      { ...yes, verdict: "Yes" },
      { ...yes, reason: " " },
      { ...yes, note: "but I didn't run it" },
      { ...yes, test: null },
      { ...yes, test: { file, name: "" } },
      { ...yes, test: { file, name: 1 } },
      { ...yes, test: { file } },
      // One test, never a whole file: a skipped one in it would go unseen.
      { ...yes, test: { file, name: null } },
      { ...yes, test: { file: "", name: "x" } },
      { ...yes, test: { file: "../other/save.test.ts", name: "x" } },
      { ...yes, test: { file: "/etc/passwd", name: "x" } },
      { ...yes, test: { file: "--config=evil.ts", name: "x" } },
      // How to run it is the machine's owner's to say, never the agent's.
      { ...yes, test: { file, name: "x", command: ["bun", "test", file] } },
      bare,
    ]) {
      expect(read(answer)).toBeNull();
    }
  });
});

test("a no needs its commit and its reason, and no test", () => {
  const no = {
    ...yes,
    verdict: "no",
    reason: "There is no test.",
    test: null,
    request: null,
    picture: null,
  };
  expect(read(no)).toMatchObject({ pass: false });
  expect(read({ ...no, reason: "" })).toBeNull();
  expect(read({ ...no, commit: "f".repeat(40) })).toBeNull();
});

test("the app hears that it rests on no evidence, on one short line without this machine's folders", () => {
  const answer = read({
    ...yes,
    reason: "Fixed in /home/ada/check-1/candidate/src/save.ts.\nno: really",
  });
  if (!answer) throw new Error("an answer");
  const folders = ["/home/ada/check-1/candidate", "/home/ada/check-1"];
  const reason = answerReason(answer, SHA, folders);
  expect(reason).toBe(
    `yes ${SHA} evidence=none: The test is src/save.test.ts > saves twice. Fixed in src/save.ts. no: really`,
  );
  // Nothing in it, or in the log, says that Wake saw anything.
  expect(`${reason} ${answerLine(answer)}`).not.toMatch(/failed|passed|saw|exit|replay/i);
  // Why Wake has no proof goes first, so that it isn't what is cut.
  expect(answerReason(answer, SHA, folders, { unproved: "it couldn't run" })).toStartWith(
    `yes ${SHA} evidence=none: No proof: it couldn't run. The test is `,
  );
  const long = { ...answer, pass: false, why: "x".repeat(400) };
  expect(answerReason(long, SHA, [])).toHaveLength(300);
  // An app refuses an answer with anything invisible in it.
  const hidden: Answer = {
    pass: false,
    why: "it\u200b breaks\u2028login",
    test: null,
    request: null,
    picture: null,
  };
  expect(answerReason(hidden, SHA, [])).toBe(`no ${SHA} evidence=none: it breaks login`);
  expect(answerReason(long, SHA, [])).toStartWith(`no ${SHA} evidence=none: x`);
  // Put together here, so that no scanner takes the test for a leak.
  const key = `gh${"p_"}${"a1B2".repeat(9)}`;
  for (const why of [`it sent ${key}`, `${"x ".repeat(105)}${key}`]) {
    for (const said of [
      answerReason({ pass: false, why, test: null, request: null, picture: null }, SHA, []),
      answerReason(answer, SHA, [], { unproved: why, unlooked: "not yet" }),
    ]) {
      expect(said).not.toContain("a1B2");
    }
  }
});

test("the shape Codex is held to has every field required and no other allowed", () => {
  const objects: Record<string, unknown>[] = [];
  const walk = (v: unknown): void => {
    if (typeof v !== "object" || v === null) return;
    const one = v as Record<string, unknown>;
    if (one.type === "object") objects.push(one);
    for (const inner of Object.values(one)) walk(inner);
  };
  walk(ANSWER_SCHEMA);
  expect(objects).toHaveLength(4);
  for (const one of objects) {
    expect(one.additionalProperties).toBe(false);
    expect(one.required).toEqual(Object.keys(one.properties as object));
  }
});
