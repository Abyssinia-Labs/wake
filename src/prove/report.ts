// What a test run said: the JUnit file both runners write, and for Bun its
// output beside it. An assertion that didn't hold is told apart from anything
// else that ends a test, since a missing import or a timeout says nothing
// about the bug, and each test keeps the exact file it is in. The code under
// test ran in the same process, so all of it is data: bounded, and read
// without trusting its shape.
import { posix } from "node:path";
import { errorLine, isAssertion } from "./bun-assertions";
import { isTestSide } from "./named-test";
import type { Runner } from "./setting";

/** `failed`: an assertion didn't hold. `threw`: it ended some other way. */
export type TestEnd = {
  /** From the repository's top folder. */
  file: string;
  /** Whole: its groups' names and its own, with " > " between them. */
  name: string;
  end: "passed" | "failed" | "threw" | "skipped";
  /** The first line of what went wrong. */
  said: string;
};

type Case = {
  suites: string[];
  name: string;
  /** As the report has it: from the folder the runner started in. */
  file: string;
  end: TestEnd["end"];
  type: string;
  message: string;
  /** How many `expect`s ran, as Bun counts them. */
  assertions: number;
  /** The error whole, with its trace. */
  body: string;
};

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };

function unescapeXml(text: string): string {
  return text.replace(
    /&(?:#(\d{1,7})|#x([0-9a-fA-F]{1,6})|([a-z]{2,4}));/g,
    (whole, dec, hex, name) => {
      if (name !== undefined) return ENTITIES[name] ?? whole;
      const code = dec === undefined ? Number.parseInt(hex, 16) : Number(dec);
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    },
  );
}

function attributes(text: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const [, name, value] of text.matchAll(/([\w:-]+)="([^"<]*)"/g)) {
    if (name !== undefined && value !== undefined) found.set(name, unescapeXml(value));
  }
  return found;
}

/** Every test case of a JUnit file, with the suites it is in; null when it isn't one. */
export function junitCases(xml: string): Case[] | null {
  if (!/<testsuites[\s>]/.test(xml) || !xml.trimEnd().endsWith("</testsuites>")) return null;
  const cases: Case[] = [];
  const suites: string[] = [];
  let open: Case | null = null;
  for (const { 0: whole, 1: close, 2: tag, 3: rest, 4: empty, index } of xml.matchAll(
    /<(\/?)([a-z-]+)((?:\s+[\w:-]+="[^"<]*")*)\s*(\/?)>/g,
  )) {
    if (tag === "testsuite") {
      if (close) suites.pop();
      else if (!empty) suites.push(attributes(rest ?? "").get("name") ?? "");
    } else if (tag === "testcase") {
      if (close) {
        open = null;
        continue;
      }
      const said = attributes(rest ?? "");
      const one: Case = {
        suites: [...suites],
        name: said.get("name") ?? "",
        // Bun has the file by that name, and its groups as the class.
        file: said.get("file") ?? said.get("classname") ?? "",
        end: "passed",
        type: "",
        message: "",
        assertions: Number(said.get("assertions") ?? 0),
        body: "",
      };
      cases.push(one);
      open = empty ? null : one;
    } else if (open && !close && (tag === "failure" || tag === "error")) {
      const said = attributes(rest ?? "");
      open.end = "threw";
      open.type = said.get("type") ?? "";
      open.message = said.get("message") ?? "";
      const from = index + whole.length;
      if (!empty) open.body = unescapeXml(xml.slice(from, xml.indexOf("<", from)));
    } else if (open && !close && tag === "skipped") open.end = "skipped";
  }
  return cases;
}

const firstLine = (text: string): string => text.trim().split("\n")[0]?.trim() ?? "";

/** Where a run was: the checkout's top folder on this machine, and the folder in it the runner started in. */
export type RunAt = { root: string; folder: string };

/**
 * A matcher's error in Vitest: its class, the words all of them have, and a
 * trace that begins in the tests. Node's own `assert` words it another way.
 */
function isVitestAssertion({ type, message, body }: Case, file: string): boolean {
  if (type !== "AssertionError" || !/^expected [\s\S]+? to \S/.test(message)) return false;
  // Past the message, which the code under test can have a word in.
  const after = body.trimStart().slice(`${type}: ${message}`.length);
  const frame = after.match(/^ ❯ (.+):\d+:\d+$/m)?.[1] ?? "";
  return frame === file || frame.endsWith(` ${file}`) || isTestSide(frame.split(" ").at(-1) ?? "");
}

function vitestEnds(cases: Case[], at: RunAt): TestEnd[] {
  return cases.map((one) => ({
    file: posix.join(at.folder, one.file),
    name: one.name,
    end: one.end === "threw" && isVitestAssertion(one, one.file) ? "failed" : one.end,
    said: firstLine(one.message),
  }));
}

/** What Bun printed for each test that failed, by its name: everything since the test before it. */
function bunFailures(output: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  let since: string[] = [];
  for (const line of output.split("\n")) {
    const [, how, name] = line.match(/^\((pass|fail|skip|todo)\) (.*?)(?: \[[\d.]+m?s\])?$/) ?? [];
    if (name === undefined) {
      since.push(line);
      continue;
    }
    if (how === "fail") found.set(name, [...(found.get(name) ?? []), since.join("\n")]);
    since = [];
  }
  return found;
}

function bunEnds(cases: Case[], output: string, at: RunAt): TestEnd[] {
  const failures = bunFailures(output);
  return cases.map((one) => {
    const file = posix.join(at.folder, one.file);
    const name = [...one.suites.slice(1), one.name].join(" > ");
    if (one.end !== "threw") return { file, name, end: one.end, said: "" };
    const all = failures.get(name) ?? [];
    const [said = ""] = all;
    const isTests = (path: string): boolean =>
      path === `${at.root}/${file}` ||
      (path.startsWith(`${at.root}/`) && isTestSide(path.slice(at.root.length + 1)));
    // Two of one name, and which said what isn't sure. With no `expect` run, what reads like
    // a matcher's error is an error that quotes one.
    const held =
      one.type === "AssertionError" &&
      one.assertions > 0 &&
      all.length === 1 &&
      isAssertion(said, isTests);
    return {
      file,
      name,
      end: held ? "failed" : "threw",
      said: errorLine(said) || (one.type === "TimeoutError" ? "it timed out" : ""),
    };
  });
}

/** Each test a run had, or null when its report can't be read. `output` is what Bun printed. */
export function testEnds(runner: Runner, xml: string, output: string, at: RunAt): TestEnd[] | null {
  const cases = junitCases(xml);
  if (!cases) return null;
  return runner === "vitest" ? vitestEnds(cases, at) : bunEnds(cases, output, at);
}

/** The first line of a run's output that names an error, for one that never got to its tests. */
export function firstError(output: string): string {
  const line = output
    .split("\n")
    .map((one) => one.trim())
    .find((one) => /^\[?(?:error|[A-Za-z]*Error)(?::|\b.*:)/.test(one));
  return (line ?? "").replace(/^\[/, "");
}
