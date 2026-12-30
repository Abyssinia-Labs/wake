// Bun calls every failure in its report an AssertionError and gives the
// error itself only in what it prints, so whether an assertion failed is
// told by the whole form Bun gives a matcher's error: a header with the
// matcher's name, and the lines that belong to that matcher. Matchers and
// forms that aren't in this table are "couldn't tell", which proves nothing
// either way: a wrong "failed" would be a false proof. Written down from
// Bun 1.3.3, and held to the Bun that runs the tests (report.test.ts).

/** Beginnings of lines, all of them there and in this order. */
type Lines = readonly string[];
type Form = { args: readonly string[]; is: readonly Lines[]; not: readonly Lines[] };

const PAIR: Lines = ["Expected: ", "Received: "];
const DIFF: Lines = ["- Expected  - ", "+ Received  + "];
const form = (args: string, is: readonly Lines[], not: readonly Lines[] = is): Form => ({
  args: [args],
  is,
  not,
});

const same = form("expected", [PAIR, DIFF], [["Expected: not "]]);
const received = form("", [["Received: "]]);
const number = form("expected", [PAIR]);
const contains = form(
  "expected",
  [["Expected to contain: ", "Received: "]],
  [["Expected to not contain: "]],
);
const calls = [["Expected number of calls: ", "Received number of calls: "]];
const words = (how: string): Form =>
  form(
    "expected",
    [[`Expected to ${how}: `, "Received: "]],
    [[`Expected to not ${how}: `, "Received: "]],
  );
/** What `toThrow` says of the error it wanted, by how it was given one. */
const thrown = (not: string): Lines[] => [
  [`Expected substring: ${not}`, "Received message: "],
  [`Expected pattern: ${not}`, "Received message: "],
  [`Expected message: ${not}`, "Received message: "],
  [`Expected constructor: ${not}`, "Received constructor: "],
];

const FORMS: Readonly<Record<string, Form>> = {
  toBe: same,
  toEqual: same,
  toStrictEqual: same,
  toMatchObject: same,
  toBeNull: received,
  toBeUndefined: received,
  toBeDefined: received,
  toBeTruthy: received,
  toBeFalsy: received,
  toBeTrue: received,
  toBeFalse: received,
  toBeNaN: received,
  toBeArray: received,
  toBeString: received,
  toBeNumber: received,
  toBeGreaterThan: number,
  toBeGreaterThanOrEqual: number,
  toBeLessThan: number,
  toBeLessThanOrEqual: number,
  toBeCloseTo: form("expected, precision", [[...PAIR, "Expected precision: "]]),
  toBeInstanceOf: form("expected", [["Expected constructor: ", "Received value: "]]),
  toBeEmpty: form(
    "",
    [["Expected value to be empty", "Received: "]],
    [["Expected value not to be ", "Received: "]],
  ),
  toBeOneOf: words("be one of"),
  toStartWith: words("start with"),
  toEndWith: words("end with"),
  toInclude: words("include"),
  toContain: contains,
  toContainEqual: contains,
  toMatch: form("expected", [["Expected substring or pattern: ", "Received: "]]),
  toHaveLength: form(
    "expected",
    [["Expected length: ", "Received length: "]],
    [["Expected length: not "]],
  ),
  toHaveProperty: {
    args: ["path", "path, value"],
    is: [["Expected path: ", "Unable to find property"], PAIR, DIFF],
    not: [
      ["Expected path: not ", "Received value: "],
      ["Expected path: ", "Expected value: not "],
    ],
  },
  toThrow: {
    args: ["", "expected"],
    is: [["Received function did not throw"], ...thrown("")],
    not: [["Error name: ", "Error message: "], ...thrown("not ")],
  },
  toHaveBeenCalled: form("", calls),
  toHaveBeenCalledTimes: form("expected", calls),
  toHaveBeenCalledWith: form(
    "...expected",
    [DIFF, ["Expected: ", "But it was not called."]],
    [["Expected mock function not to have been called with: "]],
  ),
  toHaveBeenLastCalledWith: form("...expected", [DIFF], []),
  toHaveBeenNthCalledWith: form("n, ...expected", [["Call #", ...DIFF]], []),
  toMatchInlineSnapshot: form("expected", [DIFF], []),
  toMatchSnapshot: form("expected", [DIFF], []),
};

const HEADER = /^error: expect\(received\)\.(not\.)?(\w+)\(([^)]*)\)$/;
const ERROR = /^(?:error|[A-Za-z]*Error)(?::|$)/;
const FRAME = /^\s+at /;
/** Under the line of code an error came from. */
const CARET = /^\s*\^\s*$/;

function has(lines: readonly string[], form: Lines): boolean {
  let from = 0;
  for (const start of form) {
    const at = lines.findIndex((line, i) => i >= from && line.startsWith(start));
    if (at < 0) return false;
    from = at + 1;
  }
  return true;
}

function isMatchers(lines: readonly string[]): boolean {
  const [, not, matcher = "", args = ""] = lines[0]?.match(HEADER) ?? [];
  const known = Object.hasOwn(FORMS, matcher) ? FORMS[matcher] : undefined;
  if (!known?.args.includes(args)) return false;
  return (not ? known.not : known.is).some((one) => has(lines.slice(1), one));
}

/**
 * Whether what Bun printed for one failed test is a matcher's error, raised
 * in a file that `isTests` knows as the tests' own. An error the code under
 * test throws has its own file first in the trace, whatever it says.
 */
export function isAssertion(said: string, isTests: (path: string) => boolean): boolean {
  const lines = said.split("\n");
  const errors = lines.flatMap((line, i) => (ERROR.test(line) ? [i] : []));
  const shown = errors.filter((i) => CARET.test(lines[i - 1] ?? "")).at(-1);
  if (shown === undefined) {
    // An `expect` that is all a test returns leaves no trace, and nothing else does that.
    const [only] = errors;
    if (only === undefined || errors.length > 1 || lines.some((line) => FRAME.test(line))) {
      return false;
    }
    return isMatchers(lines.slice(only));
  }
  // Something that calls itself an error came after it: which one ended the test isn't sure.
  if (shown !== errors.at(-1)) return false;
  const end = lines.findIndex((line, i) => i > shown && FRAME.test(line));
  const path = lines[end]?.match(/^\s+at (?:.*\()?(\/.*?):\d+:\d+\)?$/)?.[1];
  return path !== undefined && isTests(path) && isMatchers(lines.slice(shown, end));
}

/** The first line of the error a test ended with, for people. */
export function errorLine(said: string): string {
  return said.split("\n").findLast((line) => ERROR.test(line)) ?? "";
}
