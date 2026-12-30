// A check's answer (verdict.ts). The PR 81 review, points 1 and 3: a quoted
// line became a yes, and a yes said nothing of what was run.
import { describe, expect, test } from "bun:test";
import type { Seen } from "./runners/codex-check";
import { ANSWER_SCHEMA, type Answer, answerReason, evidenceLine, readAnswer } from "./verdict";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const command = "bun test src/save.test.ts";
const evidence = {
  test: "saves twice",
  command,
  without_fix: { exit_code: 1, result: "expected 2, got 1" },
  with_fix: { exit_code: 0, result: "3 pass" },
  staging: null as unknown,
};
const yes = { commit: SHA, verdict: "yes", reason: "Saving works.", evidence };
const ran = (script: string, exit: number) => ({ command: `/bin/zsh -lc '${script}'`, exit });
const seen: Seen = {
  commands: [ran(`cd candidate && ${command}`, 0), ran(`cd candidate && ${command}`, 1)],
  calls: [],
};
const read = (answer: unknown, what: Seen | undefined = seen, staging?: string): Answer | null =>
  readAnswer(typeof answer === "string" ? answer : JSON.stringify(answer), what, {
    commit: SHA,
    ...(staging ? { staging } : {}),
  });

describe("a yes", () => {
  test("names its test, and Wake saw that very command fail and pass", () => {
    expect(read(yes)).toMatchObject({ pass: true, why: "Saving works." });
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
    expect(readAnswer(undefined, seen, { commit: SHA })).toBeNull();
  });

  test("is none for another commit, when hedged, or with a field missing or added", () => {
    const { evidence: _evidence, ...bare } = yes;
    for (const answer of [
      { ...yes, commit: "f".repeat(40) },
      { ...yes, commit: SHA.slice(0, 12) },
      { ...yes, verdict: "unsure" },
      { ...yes, verdict: "Yes" },
      { ...yes, reason: " " },
      { ...yes, note: "but I didn't run it" },
      { ...yes, evidence: null },
      { ...yes, evidence: { ...evidence, test: "" } },
      { ...yes, evidence: { ...evidence, with_fix: undefined } },
      { ...yes, evidence: { ...evidence, without_fix: { exit_code: "1", result: "x" } } },
      bare,
    ]) {
      expect(read(answer)).toBeNull();
    }
  });

  test("is none when the test didn't fail without the fix and pass with it", () => {
    const swapped = { ...evidence, without_fix: evidence.with_fix, with_fix: evidence.without_fix };
    const both = { ...evidence, without_fix: { exit_code: 0, result: "3 pass" } };
    expect(read({ ...yes, evidence: swapped })).toBeNull();
    expect(read({ ...yes, evidence: both })).toBeNull();
  });

  test("is none when Wake didn't see both runs of it", () => {
    const [passed, failed] = seen.commands;
    if (!passed || !failed) throw new Error("two runs");
    for (const commands of [
      [],
      [passed],
      [failed],
      [passed, { ...failed, exit: 2 }],
      [passed, ran("cd candidate && bun test src/other.test.ts", 1)],
      // Its exit code was another command's.
      [passed, ran(`cd candidate && ${command}; exit 1`, 1)],
    ]) {
      expect(read(yes, { commands, calls: [] })).toBeNull();
    }
    expect(readAnswer(JSON.stringify(yes), undefined, { commit: SHA })).toBeNull();
  });

  test("is none for a command whose exit code may not be the test's", () => {
    for (const odd of [
      `${command} | tail -5`,
      `${command} || true`,
      `! ${command}`,
      `${command}; true`,
      `${command} > out.txt`,
      `sh $(cat x)`,
    ]) {
      const commands = [ran(odd, 0), ran(odd, 1)];
      const answer = { ...yes, evidence: { ...evidence, command: odd } };
      expect(read(answer, { commands, calls: [] })).toBeNull();
    }
  });

  test("where staging was given, is none without a replay that worked", () => {
    const url = "https://pr-7.staging.app.example";
    const staging = { tool: "replayEvent", result: "200, and saved" };
    const replayed = { ...yes, evidence: { ...evidence, staging } };
    const call = { server: "example", tool: "replayEvent", ok: true };
    expect(read(replayed, { ...seen, calls: [call] }, url)?.pass).toBe(true);
    expect(read(yes, { ...seen, calls: [call] }, url)).toBeNull();
    expect(read(replayed, seen, url)).toBeNull();
    expect(read(replayed, { ...seen, calls: [{ ...call, ok: false }] }, url)).toBeNull();
    expect(read(replayed, { ...seen, calls: [{ ...call, tool: "other" }] }, url)).toBeNull();
  });
});

test("a no needs its commit and its reason, and nothing it ran", () => {
  const no = { ...yes, verdict: "no", reason: "There is no test.", evidence: null };
  expect(read(no, { commands: [], calls: [] })).toMatchObject({ pass: false });
  expect(read({ ...no, reason: "" })).toBeNull();
  expect(read({ ...no, commit: "f".repeat(40) })).toBeNull();
});

test("the app gets yes or no, the commit and the proof, short and without this machine's folders", () => {
  const answer = read({ ...yes, reason: "Fixed in /home/ada/check-1/candidate/src/save.ts." });
  if (!answer) throw new Error("an answer");
  const folders = ["/home/ada/check-1/candidate", "/home/ada/check-1"];
  expect(answerReason(answer, SHA, folders)).toBe(
    `yes ${SHA}: "saves twice" failed without the fix (exit 1) and passed with it, by ${command}. Fixed in src/save.ts.`,
  );
  const long = { ...answer, pass: false, why: "x".repeat(400) };
  expect(answerReason(long, SHA, [])).toHaveLength(300);
  expect(answerReason(long, SHA, []).startsWith(`no ${SHA}: x`)).toBe(true);
  expect(evidenceLine(answer)).toContain("without the fix, exit 1: expected 2, got 1");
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
  expect(objects).toHaveLength(5);
  for (const one of objects) {
    expect(one.additionalProperties).toBe(false);
    expect(one.required).toEqual(Object.keys(one.properties as object));
  }
});
