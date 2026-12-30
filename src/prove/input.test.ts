// What reaches a proof from outside, and what leaves it: the test an agent
// names, the owner's setting, and a test's output on its way to the app.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { nextIncidents } from "../commands/incidents";
import { nextProofs, proofsLine, proofsLines } from "../commands/proofs";
import { changeConfig, defaults, loadConfig } from "../config";
import { asTaken, PROOF_OUTPUT } from "../contract-prove";
import { isTestFile, isTestName, isTestSetting, isTestSide } from "./named-test";
import { scrub, withoutNames } from "./scrub";
import { readProofs, settingFor } from "./setting";

const home = await mkdtemp(join(tmpdir(), "wake-proofs-"));
afterAll(() => rm(home, { recursive: true, force: true }));

test("a test's file stays in the repository and can't pass for an option", () => {
  for (const file of ["src/a.test.ts", "packages/web/src/routes/$id.test.tsx", "a b.test.ts"]) {
    expect(isTestFile(file)).toBe(true);
  }
  for (const file of [
    "",
    "/etc/passwd",
    "../a.test.ts",
    "src/../../a.test.ts",
    "./a.test.ts",
    "src//a.test.ts",
    "--preload=evil.ts",
    ".git/hooks/a.test.ts",
    "a\u0000.test.ts",
    "a\u202e.test.ts",
    "a\nb.test.ts",
    "a\\b.test.ts",
    `${"a".repeat(301)}.test.ts`,
    3,
    null,
  ]) {
    expect(isTestFile(file)).toBe(false);
  }
  expect(isTestName("saves twice")).toBe(true);
  for (const name of ["", " ", "a\nb", "a\u200bb", 1]) expect(isTestName(name)).toBe(false);
  expect(["a.test.ts", "test/setup.ts", "src/__snapshots__/a.snap"].every(isTestSide)).toBe(true);
  expect(["src/a.ts", "src/latest/a.ts", "contest.ts"].some(isTestSide)).toBe(false);
  for (const file of [
    "vitest.config.ts",
    "packages/web/vitest.workspace.mts",
    "vite.config.js",
    "jest.config.json",
    "bunfig.toml",
    "package.json",
    "src/setupTests.ts",
    "vitest.setup.ts",
  ]) {
    expect([file, isTestSetting(file)]).toEqual([file, true]);
  }
  for (const file of ["src/invite.ts", "src/setup.ts", "bun.lock", "src/vitest.md"]) {
    expect([file, isTestSetting(file)]).toEqual([file, false]);
  }
});

describe("the owner's setting", () => {
  const app = "app.example";
  const repo = "acme/widgets";
  const allowed = nextIncidents(
    { ...defaults(), repos: { [app]: [repo] } },
    "allow",
    app,
    "Acme/Widgets",
  );

  test("is off until said, and only where incidents may start runs", () => {
    expect(defaults().proofs).toEqual({});
    expect(proofsLines(defaults()).join("\n")).toContain("Wake runs no check's test itself");
    const without = { ...defaults(), repos: { [app]: [repo] } };
    expect(() => nextProofs(without, "allow", app, { repo, runner: "bun" })).toThrow(
      `wakectl incidents allow ${repo} --app ${app}`,
    );
    expect(() => nextProofs(allowed, "allow", app, { repo })).toThrow("usage: wakectl proofs");
    expect(proofsLine(app, "Acme/Widgets")).toBe(
      `wakectl proofs allow ${repo} --test bun|vitest --app ${app}`,
    );
  });

  test("has one runner a folder, and goes one folder at a time or whole", () => {
    let now = nextProofs(allowed, "allow", app, { repo: "Acme/Widgets", runner: "bun" });
    now = nextProofs(now, "allow", app, { repo, folder: "packages/web", runner: "bun" });
    now = nextProofs(now, "allow", app, { repo, folder: "packages/web", runner: "vitest" });
    const top = { repo, folder: "", runner: "bun" } as const;
    const web = { repo, folder: "packages/web", runner: "vitest" } as const;
    expect(now.proofs).toEqual({ [app]: [top, web] });
    const list = now.proofs[app] ?? [];
    expect(settingFor(list, "Acme/Widgets", "packages/web/src/a.test.ts")).toEqual(web);
    expect(settingFor(list, repo, "packages/website/a.test.ts")).toEqual(top);
    expect(settingFor([web], repo, "packages/website/a.test.ts")).toBeNull();
    expect(settingFor(list, "acme/other", "a.test.ts")).toBeNull();
    const one = nextProofs(now, "remove", app, { repo, folder: "packages/web" });
    expect(one.proofs).toEqual({ [app]: [top] });
    expect(nextProofs(now, "remove", app, { repo }).proofs).toEqual({});
  });

  test("goes with the consent for incidents, and comes back with nothing", async () => {
    const was = process.env.WAKE_HOME;
    process.env.WAKE_HOME = home;
    try {
      changeConfig(() => nextProofs(allowed, "allow", app, { repo, runner: "bun" }));
      expect((await loadConfig()).proofs[app]).toHaveLength(1);
      changeConfig((now) => nextIncidents(now, "remove", app, repo));
      expect((await loadConfig()).proofs).toEqual({});
      changeConfig((now) => nextIncidents(now, "allow", app, repo));
      expect((await loadConfig()).proofs).toEqual({});
      expect(await readFile(join(home, "config.json"), "utf8")).toContain('"proofs": {}');
    } finally {
      if (was === undefined) delete process.env.WAKE_HOME;
      else process.env.WAKE_HOME = was;
    }
  });

  test("read from the file, an entry Wake can't read is left out", () => {
    const read = (v: unknown) =>
      readProofs(
        v,
        (d) => d,
        (one): one is string => one === repo,
      );
    const good = { repo, folder: "", runner: "vitest" };
    const bad = [
      { ...good, runner: "sh -c" },
      { ...good, folder: "../other" },
      { ...good, folder: "/etc" },
      { ...good, folder: "-x" },
      { ...good, repo: "nope" },
      null,
    ];
    expect(read({ [app]: [...bad, good] })).toEqual({ [app]: [good] } as never);
    for (const v of [null, [], "x", { [app]: bad }, { [app]: 1 }]) expect(read(v)).toEqual({});
  });
});

describe("a test's output", () => {
  const out = (text: string): string => scrub(text, ["/w/check-1/candidate"], PROOF_OUTPUT);

  test("leaves without this machine's folders, codes and unseen characters", () => {
    const esc = String.fromCharCode(27);
    expect(out(`${esc}[31mfail${esc}[0m /w/check-1/candidate/src/a.ts\u200b:3\r\nnext`)).toBe(
      "fail src/a.ts:3\nnext",
    );
    expect(out(`at ${homedir()}/x`)).toBe("at ~/x");
    // A Mac's disk takes any case, and a program may write it as it likes.
    expect(out(`at ${homedir().toUpperCase()}/x`)).toBe("at ~/x");
    expect(out("at /W/Check-1/candidate/src/a.ts")).toBe("at src/a.ts");
  });

  test("leaves without anything that looks like a credential", () => {
    // Put together here, so that no scanner takes the test for a leak.
    const key = `gh${"p_"}${"a1B2".repeat(9)}`;
    for (const text of [
      `token is ${key} there`,
      `Authorization: Bearer ${"abc123".repeat(4)}`,
      `postgres://ada:${"hunter2"}@db.example/x`,
      `{"password": "${"hunter2"}"}`,
      `API_KEY=${"hunter2"}`,
      `-----BEGIN PRIVATE KEY-----\n${"hunter2"}\n-----END PRIVATE KEY-----`,
      `x ${"Zz9".repeat(14)} y`,
      `https://hooks.slack${".com/services/"}T0/B0/${"abc123".repeat(5)}`,
    ]) {
      expect(out(text)).toContain("[hidden]");
      expect(out(text)).not.toMatch(/hunter2|a1B2|abc123|Zz9/);
    }
    // A commit isn't one.
    expect(out(`at ${"0a".repeat(20)}`)).toBe(`at ${"0a".repeat(20)}`);
  });

  // The PR 82 review: what a cut went through no longer looked like a secret.
  test("hides a token wherever it is in a long text, with lines and without", () => {
    const key = `gh${"p_"}${"a1B2".repeat(9)}`;
    const lengths = [200, PROOF_OUTPUT, 3 * PROOF_OUTPUT, 120_000];
    for (const [length, fill] of lengths.flatMap((n) => [
      [n, "word "] as const,
      [n, "line\n"] as const,
      [n, "x."] as const,
    ])) {
      const filled = fill.repeat(length);
      const third = Math.floor((PROOF_OUTPUT - 3) / 3);
      // Over the ends of the text, the display's own two cuts, and where 50,000 from either end was one.
      const borders = [0, third, length - (PROOF_OUTPUT - 3 - third), 50_000, length - 50_000];
      for (const border of borders.filter((at) => at >= 0 && at <= length)) {
        for (const into of [0, 1, 20, key.length]) {
          const at = Math.max(0, Math.min(border, length) - into);
          const text = `${filled.slice(0, at)} ${key} ${filled.slice(0, length - at)}`;
          const shown = out(text);
          expect(shown).not.toMatch(/a1B|B2a|1B2/);
          expect(shown.length).toBeLessThanOrEqual(PROOF_OUTPUT);
        }
      }
    }
  });

  test("hides a private key whose beginning is far from what is shown", () => {
    const body = `${"MIIEvQ/abc+def/ghi+".repeat(3)}\n`.repeat(4_000);
    const text = `-----BEGIN PRIVATE KEY-----\n${body}-----END PRIVATE KEY-----\n(fail) saves`;
    expect(out(text)).toBe("[hidden]\n(fail) saves");
  });

  // Measured against itself, in work done and not by the clock: a busy machine is no fault of the rules.
  test("takes about twice the work for twice the text, whatever it is made of", () => {
    const work = (text: string): number => {
      const each = Array.from({ length: 3 }, () => {
        const began = process.cpuUsage();
        out(text);
        return process.cpuUsage(began).user;
      });
      return Math.min(...each);
    };
    const shapes = [
      "x",
      "a-",
      "token ",
      "basic   ",
      "http://a:b",
      "-----BEGIN A-----",
      "a session\n",
    ];
    for (const shape of shapes) {
      const text = shape.repeat(200_000 / shape.length);
      work(text);
      // Four times as much is what a rule that starts over at every character would take.
      expect([shape, work(text + text) / work(text) < 3.2]).toEqual([shape, true]);
    }
  }, 30_000);

  test("says nothing at all when it is all secrets", () => {
    const hooks = Array.from(
      { length: 300 },
      (_, i) => `hooks.slack${".com/services/"}${String(i).padStart(4, "0")}${"aB1/".repeat(10)}`,
    );
    expect(out(hooks.join(" "))).toBe("[hidden]");
  });

  // GitHub's own account is `runner`: "no test runner" came out as "no test user".
  test("has the account's and the machine's names taken out, and no word they are part of", () => {
    const text = "/x/mark/a mark@studio.local: a marker in remark.ts, by mark";
    const names = [
      ["studio.local", "this-machine"],
      ["mark", "user"],
    ] as const;
    expect(withoutNames(text, names)).toBe(
      "/x/user/a user@this-machine: a marker in remark.ts, by user",
    );
    expect(withoutNames("no test runner", [["runner", "user"]])).toBe("no test runner");
  });

  test("is cut in the middle, after what is hidden", () => {
    const text = `start\n${"line\n".repeat(5_000)}end`;
    expect(out(text)).toHaveLength(PROOF_OUTPUT);
    expect(out(text)).toStartWith("start\n");
    expect(out(text)).toEndWith("\nend");
  });
});

test("an app's answer to a proof is yes, a no with its why, or nothing Wake reads", () => {
  expect(asTaken({ taken: true })).toEqual({ taken: true });
  expect(asTaken({ taken: false, why: "over" })).toEqual({ taken: false, why: "over" });
  expect(asTaken({ taken: false, why: 3 })).toEqual({ taken: false, why: "it didn't say why" });
  for (const v of [null, {}, "ok", { taken: "yes" }]) expect(() => asTaken(v)).toThrow();
});
