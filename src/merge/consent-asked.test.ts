// The question before an owner's consent to dependency updates is kept
// (commands/merge-updates.ts): a person's yes in a terminal, and nothing else.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergeUpdates } from "../commands/merge-updates";
import { type Config, defaults, loadConfig, paths } from "../config";
import type { NamedCheck } from "../consent";
import type { Io } from "../prompt";
import { CI, named, OTHER } from "../test-merge-updates";

const DOMAIN = "acme.dev";
const REPO = "acme/widgets";
const before = process.env.WAKE_HOME;
const home = mkdtempSync(join(tmpdir(), "wake-consent-"));
process.env.WAKE_HOME = home;
afterAll(() => {
  if (before === undefined) delete process.env.WAKE_HOME;
  else process.env.WAKE_HOME = before;
  rmSync(home, { recursive: true, force: true });
});

const kept = (updates: Config["updates"]): void =>
  writeFileSync(
    paths().config,
    JSON.stringify({
      ...defaults(),
      apps: {
        [DOMAIN]: {
          ...{ domain: DOMAIN, app: "acme", agent: { id: "a1", name: "Claude" } },
          ...{ httpBase: "https://acme.dev", pairedAt: 1 },
        },
      },
      repos: { [DOMAIN]: [REPO] },
      updates,
    }),
  );
const updates = async () => (await loadConfig()).updates;
beforeEach(() => {
  kept({});
  Object.assign(there, { asked: [], from: CI });
});

/** Somebody at a terminal who types `answer`, and what they saw and what was kept as they were asked. */
function person(answer: string) {
  const seen: string[] = [];
  const asked: { question: string; kept: Config["updates"] }[] = [];
  const io: Io = {
    ask: async (question) => {
      asked.push({ question, kept: await updates() });
      return answer;
    },
    say: (line) => void seen.push(line),
    close: () => undefined,
  };
  return { seen, asked, open: () => io };
}
/** The names GitHub was asked about, and who reports them there. */
const there = { asked: [] as string[][], from: CI };
const checksOf = async (_repo: string, names: readonly string[]): Promise<NamedCheck[]> => {
  there.asked.push([...names]);
  return names.map((name) => ({ name, from: there.from }));
};
const allow = async (open: () => Io | null, ...checks: string[]) =>
  await mergeUpdates(await loadConfig(), "allow", DOMAIN, REPO, checks, { open, checksOf });

test("yes keeps it, and not before; what it is a yes to is said first", async () => {
  const { seen, asked, open } = person("y");
  await allow(open, "web", "types");
  expect(asked).toEqual([{ question: expect.stringContaining("[y/N]"), kept: {} }]);
  const said = seen.join("\n");
  expect(said).toContain("nobody looks at them first");
  expect(said).toContain(
    "Only once this passed there: web (CI, GitHub Actions), types (CI, GitHub Actions)",
  );
  expect(said).toContain("a package that somebody took over an hour ago");
  expect(said).toContain("new majors among them");
  expect(said).toContain("If a push to the default branch deploys");
  expect(await updates()).toEqual({ [DOMAIN]: { [REPO]: named("web", "types") } });
});

test("no, or just Enter, keeps nothing", async () => {
  for (const answer of ["n", ""]) {
    const { asked, open } = person(answer);
    await allow(open, "web");
    expect([answer, asked.length, await updates()]).toEqual([answer, 1, {}]);
  }
});

test("without a terminal it keeps nothing and says who has to do it", async () => {
  await expect(allow(() => null, "web")).rejects.toThrow("run it yourself in a terminal");
  expect([await updates(), there.asked]).toEqual([{}, []]);

  // The command itself, with a yes from a pipe.
  const file = readFileSync(paths().config, "utf8");
  const cli = join(import.meta.dir, "..", "cli.ts");
  const run = Bun.spawn(
    [process.execPath, cli, "merges", "allow", REPO, "--updates", "--check", "web"],
    { env: { ...process.env, WAKE_HOME: home }, stdin: Buffer.from("y\n"), stderr: "pipe" },
  );
  expect(await run.exited).not.toBe(0);
  expect(await new Response(run.stderr).text()).toContain("run it yourself in a terminal");
  expect(readFileSync(paths().config, "utf8")).toBe(file);
});

test("the same again asks nothing, other checks do, and taking it back never does", async () => {
  kept({ [DOMAIN]: { [REPO]: named("web", "types") } });
  const { asked, open } = person("n");
  await allow(open, "types", "web", "web");
  expect(asked).toHaveLength(0);
  // The same check under another name on GitHub is the same check.
  there.from = { ...CI, name: "Checks, GitHub Actions" };
  await allow(open, "web", "types");
  expect(asked).toHaveLength(0);
  await allow(open, "web");
  expect(asked).toHaveLength(1);
  // The same name from somebody else isn't.
  there.from = OTHER;
  await allow(open, "web", "types");
  expect(asked).toHaveLength(2);
  expect(await updates()).toEqual({ [DOMAIN]: { [REPO]: named("web", "types") } });
  await mergeUpdates(await loadConfig(), "remove", DOMAIN, REPO, [], {
    open: () => {
      throw new Error("asked");
    },
    checksOf,
  });
  expect(await updates()).toEqual({});
});

test("a repository that isn't approved is refused before anything is asked", async () => {
  const { asked, open } = person("y");
  const other = mergeUpdates(await loadConfig(), "allow", DOMAIN, "acme/other", ["web"], {
    open,
    checksOf,
  });
  await expect(other).rejects.toThrow("wakectl repos allow acme/other");
  expect([asked, there.asked]).toEqual([[], []]);
});

test("a check nobody can be named for is refused, and nothing is kept", async () => {
  const { asked, open } = person("y");
  const refused = mergeUpdates(await loadConfig(), "allow", DOMAIN, REPO, ["web"], {
    open,
    checksOf: () => Promise.reject(new Error('No check named "web"')),
  });
  await expect(refused).rejects.toThrow("No check named");
  expect([asked, await updates()]).toEqual([[], {}]);
});
