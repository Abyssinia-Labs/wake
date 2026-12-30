// The test a check names: one test in one file, and nothing that says how to
// run it (runners.ts). It comes from an agent, and the file ends up in a path
// and a command's arguments. Never a whole file: which of its tests failed
// and which passes now is what a proof is about.

/** `file` is relative to the repository's top folder; `name` is the test's whole name, after its groups' with " > ". */
export type NamedTest = { file: string; name: string };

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
/** What says which tests run and how: the runners' own files, and `package.json`, which can too. */
const SETTING =
  /(?:^|\/)(?:(?:vitest|vite|jest)\.[\w.-]+\.(?:[cm]?[jt]s|json)|bunfig\.toml|package\.json|(?:vitest|jest|tests?)[.-]?setup\.[cm]?[jt]sx?|setup[.-]?tests?\.[cm]?[jt]sx?)$/i;

/** Whether a file is a test, or something only tests use, by its name. */
export const isTestSide = (path: string): boolean => TEST.test(path) || SUPPORT.test(path);
export const isTestSetting = (path: string): boolean => SETTING.test(path);

/** As it is shown and sent: `src/save.test.ts > saves twice`. */
export const titleOf = (test: NamedTest): string => `${test.file} > ${test.name}`;
