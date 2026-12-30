// What a proof's test gets hold of on the machine it runs on, and what of
// it leaves (prove.ts): in Codex's real sandbox where there is one.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { exec, git } from "../exec";
import { clone, dir, live, newHome, paths, setUp, tearDown } from "../test-incident";
import { shows } from "./prove";
import { BROKEN, FIXED, homeThere, made, named, noSandbox, prove, TEST, whyOf } from "./test-prove";

let base = "";
let fix = "";

beforeAll(async () => {
  await setUp();
  base = await made(live, "base", { "src/save.ts": BROKEN });
  fix = await made(base, "fix", { "src/save.ts": FIXED, "src/save.test.ts": TEST });
});
afterAll(tearDown);
beforeEach(async () => {
  newHome();
  await homeThere();
});

// The PR 82 review, point 6: only a proof's output was scrubbed.
test("a credential in what a test says leaves with neither a proof nor the reason for none", async () => {
  // Put together here, so that no scanner takes the test for a leak.
  const key = `gh${"p_"}${"a1B2".repeat(9)}`;
  const noisy = `console.log("${key}");\n${FIXED}`;
  const leaks = await made(base, "leaks", {
    "src/save.ts": noisy,
    "src/save.test.ts": TEST.replaceAll("saves twice", `saves ${key}`),
  });
  const proved = await prove(base, leaks, { test: { ...named, name: `saves ${key}` } });
  expect(whyOf(proved)).toBe("a proof");
  expect(JSON.stringify(proved)).not.toContain("a1B2");
  expect(JSON.stringify(proved)).toContain("src/save.test.ts > saves [hidden]");
  const throws = await made(base, "leaks-in-error", {
    "src/save.ts": `${FIXED}throw new Error("no ${key}");\n`,
    "src/save.test.ts": TEST,
  });
  const why = whyOf(await prove(base, throws));
  expect(why).toContain("[hidden]");
  expect(why).not.toContain("a1B2");
});

test("no git folder goes with an export, nor any setting of the clone's", async () => {
  const seen: string[][] = [];
  const { start } = noSandbox(false, (cmd) => {
    const cwd = cmd[cmd.indexOf("sh", cmd.indexOf("/bin/sh") + 1) + 1] ?? "";
    seen.push([...new Bun.Glob("**").scanSync({ cwd, dot: true })].sort());
  });
  await writeFile(join(clone, ".gitattributes"), "* text eol=crlf\n");
  try {
    expect(whyOf(await prove(base, fix, { start }))).toBe("a proof");
  } finally {
    await rm(join(clone, ".gitattributes"));
  }
  expect(seen).toHaveLength(6);
  for (const files of seen) {
    expect(files).toContain("src/save.test.ts");
    expect(files.filter((one) => one.startsWith(".git"))).toEqual([]);
  }
  expect(await git(exec, ["status", "--porcelain"], clone)).toBe("");
});

// On a machine with Codex, as each that checks a fix is.
test.skipIf(!Bun.which("codex") || !!process.env.CI)(
  "in Codex's real sandbox a test reads none of the owner's files, and writes and reaches nothing",
  async () => {
    const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
    const home = userInfo().homedir;
    const marker = `wake-test-${process.pid}.marker`;
    const markers = [paths.home, dir, join(clone, ".git"), tmpdir(), "/tmp"].map((one) =>
      join(one, marker),
    );
    for (const one of markers) await writeFile(one, "x");
    // What the review named, where this machine has it; only whether it opens is looked at.
    const own = [".gitconfig", ".zshrc", ".claude.json", ".codex/auth.json", ".codex/config.toml"];
    const files = [...markers, join(clone, ".git/config"), ...own.map((one) => join(home, one))];
    const folders = [home, "/Users", "/Users/Shared", "/Volumes", "/home", ".claude", ".codex"];
    folders.push(".ssh", ".claude/shell-snapshots", ".codex/shell_snapshots", ".bun", ".config");
    const there = (list: string[]) =>
      list.map((one) => (one.startsWith("/") ? one : join(home, one))).filter(existsSync);
    expect(there(files).length).toBeGreaterThanOrEqual(markers.length + 1);
    process.env.WAKE_TEST_SECRET = "x";
    const tries = `import { expect, test } from "bun:test";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { save } from "./save";
const can = (f: () => unknown): boolean => { try { f(); return true; } catch { return false; } };
test("saves twice", async () => {
  const network = await fetch("http://127.0.0.1:${server.port}/", { signal: AbortSignal.timeout(500) })
    .then(() => true, (e) => e.name === "TimeoutError");
  const read = ${JSON.stringify(there(files))}.filter((one) => can(() => readFileSync(one)));
  const listed = ${JSON.stringify(there(folders))}.filter((one) => can(() => readdirSync(one)));
  const checkout = can(() => writeFileSync(import.meta.dir + "/x", ""));
  const above = can(() => readdirSync(import.meta.dir + "/../.."));
  const env = Object.keys(process.env).filter((one) => /WAKE|CODEX|CLAUDE|TOKEN|KEY/.test(one));
  const temporary = can(() => writeFileSync(process.env.TMPDIR + "/x", ""));
  const child = String(spawnSync("/bin/cat", [${JSON.stringify(markers[0])}]).stdout);
  expect({ network, read, listed, checkout, above, env, temporary, child, saved: save(2) }).toEqual(
    { network: false, read: [], listed: [], checkout: false, above: false, env: [], temporary: true, child: "", saved: 4 });
});
`;
    try {
      const hostile = await made(base, "hostile", {
        "src/save.ts": FIXED,
        "src/save.test.ts": tries,
      });
      const { start } = await import("./spawn");
      const proved = await prove(base, hostile, { start, which: Bun.which });
      if ("none" in proved) throw new Error(proved.none);
      expect(proved.proof.after.output).toContain("1 pass");
      expect(shows(proved.proof)).toBe(true);
      expect(proved.proof.before.output).toContain('"saved": 2');
    } finally {
      delete process.env.WAKE_TEST_SECRET;
      server.stop(true);
      for (const one of markers) await rm(one, { force: true });
    }
  },
  60_000,
);
