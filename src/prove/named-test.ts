// The test a check names: a file and perhaps one test in it, and nothing
// that says how to run it (runners.ts). It comes from an agent, and the file
// ends up in a path and a command's arguments.

/** `file` is relative to the repository's top folder; without a name it is the whole file. */
export type NamedTest = { file: string; name: string | null };

const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** A path inside the repository, spelled plainly: it can't leave it, look like an option or hide anything. */
export function isTestFile(v: unknown): v is string {
  if (typeof v !== "string" || v.length > 300 || HIDDEN.test(v) || v.includes("\\")) return false;
  if (v.startsWith("-")) return false;
  return v
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== ".." && part !== ".git");
}

export function isTestName(v: unknown): v is string {
  return typeof v === "string" && v.trim() !== "" && v.length <= 1_000 && !HIDDEN.test(v);
}

const TEST = /[._](?:test|spec)\.[cm]?[jt]sx?$/;
const SUPPORT =
  /(?:^|\/)(?:__tests__|__snapshots__|__fixtures__|__mocks__|fixtures|testdata|tests?)\/|(?:^|\/)test-[^/]+$/;

/** Whether a file is a test, by its name. */
export const isTest = (path: string): boolean => TEST.test(path);
/** Whether it is a test, or something only tests use. */
export const isTestSide = (path: string): boolean => isTest(path) || SUPPORT.test(path);

/** As it is shown and sent: `src/save.test.ts > saves twice`. */
export function titleOf(test: NamedTest): string {
  return test.name === null ? test.file : `${test.file} > ${test.name}`;
}
