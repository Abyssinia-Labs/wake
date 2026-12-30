// The rules an incident's run keeps (incidents.ts), its attempts
// (attempts.ts) and its owner's consent.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attemptsMade, takeAttempt } from "./attempts";
import { consentNotes, incidentsLines, nextIncidents } from "./commands/incidents";
import { withoutRepo } from "./commands/repos";
import { type Config, defaults, incidentsAllowed, type PairedApp } from "./config";
import type { Summons } from "./contract";
import { attemptKey, incidentRefusal, incidentSlots, minutesFor } from "./incidents";

const dir = await mkdtemp(join(tmpdir(), "wake-incidents-"));
afterAll(() => rm(dir, { recursive: true, force: true }));

const SHA = "0123456789abcdef0123456789abcdef01234567";
const app = (tool: "claude" | "codex" | "cursor"): PairedApp => ({
  domain: "app.example",
  app: "example",
  agent: { id: "a1", name: "Agent" },
  tool,
  httpBase: "https://app.example",
  pairedAt: 1,
});
const config: Config = {
  ...defaults(),
  apps: { "app.example/a": app("claude") },
  repos: { "app.example": ["acme/widgets"] },
  incidents: { "app.example": ["acme/widgets"] },
};
const fix: Summons = {
  id: "s1",
  app: "example",
  kind: "incident",
  target: { kind: "incident", ref: "INC-1", url: "https://app.example/i/1" },
  repo: "Acme/Widgets",
  branch: "inc-1",
  commit: SHA,
  at: 1,
};
const { branch: _branch, ...branchless } = fix;
const check: Summons = { ...branchless, kind: "incident-check", base: "f".repeat(40) };

describe("what is refused", () => {
  test("nothing, for a fix by Claude Code and a check by Codex where the owner consented", () => {
    expect(incidentRefusal(config, app("claude"), fix)).toBeNull();
    expect(incidentRefusal(config, app("codex"), check)).toBeNull();
  });
  test("both, without consent, saying the command that gives it", () => {
    const none = { ...config, incidents: {} };
    for (const [tool, summons] of [
      ["claude", fix],
      ["codex", check],
    ] as const) {
      expect(incidentRefusal(none, app(tool), summons)).toContain(
        "wakectl incidents allow acme/widgets --app app.example",
      );
    }
  });
  test("consent alone, once the repository's approval is gone", () => {
    expect(incidentRefusal({ ...config, repos: {} }, app("claude"), fix)).toContain(
      "wakectl repos allow",
    );
  });
  test("Cursor for either, Codex for a fix, Claude Code for a check", () => {
    for (const summons of [fix, check]) {
      expect(incidentRefusal(config, app("cursor"), summons)).toContain("doesn't hide credentials");
    }
    expect(incidentRefusal(config, app("codex"), fix)).toContain("Claude Code writes");
    expect(incidentRefusal(config, app("claude"), check)).toContain("Codex checks");
  });
  test("one with no commit, no repository, or a kind this Wake doesn't know", () => {
    const { commit: _commit, ...uncommitted } = fix;
    expect(incidentRefusal(config, app("claude"), uncommitted)).toContain("whole id");
    const { repo: _repo, ...homeless } = check;
    expect(incidentRefusal(config, app("codex"), homeless)).toContain("names the repository");
    expect(incidentRefusal(config, app("claude"), { ...fix, kind: "incident-page" })).toContain(
      "Update Wake",
    );
  });
  test("a check without the version that broke, or with the change itself in its place", () => {
    const { base: _base, ...baseless } = check;
    for (const summons of [baseless, { ...check, base: SHA }]) {
      expect(incidentRefusal(config, app("codex"), summons)).toContain("the version that broke");
    }
  });
  test("no ordinary summons, whatever its commit", () => {
    expect(incidentRefusal(defaults(), app("cursor"), { ...fix, kind: "assigned" })).toBeNull();
  });
});

describe("consent", () => {
  test("is off by default, and needs the repository approved first", () => {
    const base = { ...config, incidents: {} };
    expect(defaults().incidents).toEqual({});
    expect(incidentsAllowed(base, "app.example", "acme/widgets")).toBe(false);
    expect(() => nextIncidents(base, "allow", "app.example", "acme/other")).toThrow(
      "wakectl repos allow acme/other",
    );
    const next = nextIncidents(base, "allow", "app.example", "Acme/Widgets");
    expect(incidentsAllowed(next, "app.example", "acme/widgets")).toBe(true);
    // One app's consent is no other's.
    expect(incidentsAllowed(next, "other.example", "acme/widgets")).toBe(false);
  });
  test("is taken back alone, and goes with the repository's approval", () => {
    const back = nextIncidents(config, "remove", "app.example", "acme/widgets");
    expect(back.incidents).toEqual({});
    expect(back.repos).toEqual(config.repos);
    const removed = { ...config, repos: withoutRepo(config.repos, "app.example", "acme/widgets") };
    expect(incidentsAllowed(removed, "app.example", "acme/widgets")).toBe(false);
  });
  test("the command shows it, and says which tool is missing", () => {
    expect(incidentsLines({ ...config, incidents: {} }).join()).toContain("No app's incidents");
    expect(incidentsLines(config).join("\n")).toContain("acme/widgets");
    const notes = consentNotes(config, "app.example").join("\n");
    expect(notes).toContain("Codex isn't paired");
    expect(notes).not.toContain("Claude Code isn't paired");
  });
  test("keeps a slot only where an incident could start and there are two", () => {
    expect(incidentSlots(config)).toBe(1);
    expect(incidentSlots({ ...config, maxRuns: 1 })).toBe(0);
    expect(incidentSlots({ ...config, incidents: {} })).toBe(0);
    expect(incidentSlots({ ...config, repos: {} })).toBe(0);
    expect(incidentSlots({ ...config, apps: {} })).toBe(0);
  });
  test("an incident's run is stopped sooner, and never later", () => {
    expect(minutesFor(config, fix)).toBe(45);
    expect(minutesFor(config, { kind: "assigned" })).toBe(120);
    expect(minutesFor({ ...config, runTimeoutMinutes: 20 }, fix)).toBe(20);
  });
});

describe("attempts", () => {
  test("two and no more, kept in the file, each incident's its own", () => {
    const file = join(dir, "attempts.json");
    expect([takeAttempt(file, "a", 2, 1), takeAttempt(file, "b", 2, 1)]).toEqual([1, 1]);
    expect(takeAttempt(file, "a", 2, 2)).toBe(2);
    expect(takeAttempt(file, "a", 2, 3)).toBeNull();
    expect([attemptsMade(file, "a"), attemptsMade(file, "b")]).toEqual([2, 1]);
  });
  test("a count that can't be read starts nothing", async () => {
    for (const [name, text] of [
      ["torn.json", '{"a":[1'],
      ["wrong.json", '{"a":2}'],
      ["list.json", "[]"],
    ] as const) {
      const file = join(dir, name);
      await writeFile(file, text);
      expect(() => takeAttempt(file, "a", 2, 1)).toThrow("couldn't read how many attempts");
      expect(() => attemptsMade(file, "a")).toThrow("couldn't read how many attempts");
    }
  });
  test("a check is counted by what it reads, whatever the app calls the incident", () => {
    const renamed = { ...check, target: { ...check.target, ref: "INC-2" } };
    expect(attemptKey(app("codex"), renamed)).toBe(attemptKey(app("codex"), check));
    const other = { ...check, commit: "e".repeat(40) };
    expect(attemptKey(app("codex"), other)).not.toBe(attemptKey(app("codex"), check));
  });
});

test("a refusal for want of consent begins as the spec has it, which apps go by", () => {
  const summons = {
    kind: "incident",
    repo: "Acme/Widgets",
    commit: SHA,
  } as Summons;
  const why = (over: Partial<Config>) =>
    incidentRefusal({ ...config, ...over }, app("claude"), summons);
  expect(why({ repos: {} })).toStartWith("This machine hasn't approved acme/widgets for ");
  expect(why({ incidents: {} })).toStartWith(
    "Incidents may not start runs in acme/widgets on this machine.",
  );
});
