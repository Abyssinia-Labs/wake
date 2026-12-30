// What a test run said: the JUnit file both runners write, and for Bun its
// output beside it. An assertion that didn't hold is told apart from anything
// else that ends a test, since a missing import or a timeout says nothing
// about the bug. The code under test ran in the same process, so all of it
// is data: bounded, and read without trusting its shape.
import type { Runner } from "./setting";

/** `failed`: an assertion didn't hold. `threw`: it ended some other way. */
export type TestEnd = {
  name: string;
  end: "passed" | "failed" | "threw" | "skipped";
  /** The first line of what went wrong. */
  said: string;
};

type Case = {
  suites: string[];
  name: string;
  end: TestEnd["end"];
  type: string;
  message: string;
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
  for (const [, close, tag, rest, empty] of xml.matchAll(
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
      const name = attributes(rest ?? "").get("name") ?? "";
      const one: Case = { suites: [...suites], name, end: "passed", type: "", message: "" };
      cases.push(one);
      open = empty ? null : one;
    } else if (open && !close && (tag === "failure" || tag === "error")) {
      const said = attributes(rest ?? "");
      open.end = "threw";
      open.type = said.get("type") ?? "";
      open.message = said.get("message") ?? "";
    } else if (open && !close && tag === "skipped") open.end = "skipped";
  }
  return cases;
}

const firstLine = (text: string): string => text.trim().split("\n")[0]?.trim() ?? "";

/** Vitest gives each failure the name of its error. */
function vitestEnds(cases: Case[]): TestEnd[] {
  return cases.map(({ name, end, type, message }) => ({
    name,
    end: end === "threw" && type === "AssertionError" ? "failed" : end,
    said: firstLine(message),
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

const ERROR = /^(?:error|[A-Za-z]*Error)(?::|$)/;

/** The error a test ended with: the last one printed, since what the code logged itself comes before it. */
function lastError(said: string): string {
  const lines = said.split("\n");
  return lines.slice(lines.findLastIndex((line) => ERROR.test(line))).join("\n");
}

/** Whether that is a failed `expect`, or an assertion of Node's. */
function isBunAssertion(said: string): boolean {
  const error = lastError(said);
  if (/^AssertionError\b/.test(error) || /^error: expect\(/.test(error)) return true;
  // One with words of its own, or about a promise, is told by what it sets side by side.
  return /^error:/.test(error) && /^Expected\b/m.test(error) && /^Received\b/m.test(error);
}

/** Bun calls every failure an AssertionError in its file, so its output says which are. */
function bunEnds(cases: Case[], output: string): TestEnd[] {
  const failures = bunFailures(output);
  return cases.map(({ suites, name, end, type }) => {
    const full = [...suites.slice(1), name].join(" > ");
    if (end !== "threw") return { name: full, end, said: "" };
    const all = failures.get(full) ?? [];
    const held = type === "AssertionError" && all.length > 0 && all.every(isBunAssertion);
    const said = firstLine(lastError(all.at(-1) ?? ""));
    return {
      name: full,
      end: held ? "failed" : "threw",
      said: said || (type === "TimeoutError" ? "it timed out" : ""),
    };
  });
}

/** Each test a run had, or null when its report can't be read. `output` is what Bun printed. */
export function testEnds(runner: Runner, xml: string, output: string): TestEnd[] | null {
  const cases = junitCases(xml);
  if (!cases) return null;
  return runner === "vitest" ? vitestEnds(cases) : bunEnds(cases, output);
}

/** The first line of a run's output that names an error, for one that never got to its tests. */
export function firstError(output: string): string {
  const line = output
    .split("\n")
    .map((one) => one.trim())
    .find((one) => /^\[?(?:error|[A-Za-z]*Error)(?::|\b.*:)/.test(one));
  return (line ?? "").replace(/^\[/, "").slice(0, 200);
}
