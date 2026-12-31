import { afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Exec } from "./exec";
import { type Program, programOnDisk, Renewal, startsAgain } from "./renewal";

/** A program on disk that a test can replace. */
function disk(mark: string | null, version: string | null = "0.9.0") {
  const now = { mark, version, asked: 0 };
  const program: Program = {
    mark: () => now.mark,
    version: async () => {
      now.asked += 1;
      return now.version;
    },
  };
  return { now, program };
}

function renewalOf(program: Program | null, renews = true) {
  const notes: string[] = [];
  const renewal = new Renewal({
    program,
    current: "0.9.0",
    renews,
    note: (line) => notes.push(line),
  });
  return { renewal, notes };
}

describe("Renewal", () => {
  test("another copy is taken once two looks in a row find the same", async () => {
    const { now, program } = disk("a");
    const { renewal, notes } = renewalOf(program);
    await renewal.look();
    expect(now.asked).toBe(0);
    // Its own copy is asked once, too: it can have been replaced before the first look.
    for (let i = 0; i < 3; i += 1) await renewal.look();
    expect(now.asked).toBe(1);
    Object.assign(now, { mark: "b", version: "0.9.1" });
    await renewal.look();
    expect(renewal.next).toBeNull();
    // Still being written.
    now.mark = "c";
    await renewal.look();
    expect(renewal.next).toBeNull();
    await renewal.look();
    expect(renewal.next).toBe("0.9.1");
    expect(renewal.state).toEqual({ version: "0.9.0", next: "0.9.1", renews: true });
    await renewal.look();
    expect(now.asked).toBe(2);
    expect(notes).toHaveLength(1);
  });

  test("one that was replaced before the first look is found, also when nothing was there", async () => {
    for (const first of ["b", null]) {
      const { now, program } = disk(first, "0.9.1");
      const { renewal } = renewalOf(program);
      await renewal.look();
      now.mark = "b";
      await renewal.look();
      await renewal.look();
      expect(renewal.next).toBe("0.9.1");
    }
  });

  test("the listener ends only for the very copy that answered", async () => {
    for (const after of ["c", null]) {
      const { now, program } = disk("b", "0.9.1");
      const { renewal } = renewalOf(program);
      await renewal.look();
      await renewal.look();
      expect(renewal.confirm()).toBe("0.9.1");
      now.mark = after;
      expect(renewal.confirm()).toBeNull();
      expect(renewal.next).toBeNull();
    }
  });

  test("one replaced while it was asked is no answer", async () => {
    const { now, program } = disk("b", "0.9.1");
    const { renewal } = renewalOf({
      ...program,
      version: async () => {
        now.mark = "c";
        return "0.9.1";
      },
    });
    await renewal.look();
    await renewal.look();
    expect(renewal.next).toBeNull();
  });

  test("one that is taken away or replaced again no longer waits", async () => {
    const { now, program } = disk("a");
    const { renewal } = renewalOf(program);
    await renewal.look();
    Object.assign(now, { mark: "b", version: "0.9.1" });
    await renewal.look();
    await renewal.look();
    expect(renewal.next).toBe("0.9.1");
    now.mark = null;
    await renewal.look();
    expect(renewal.next).toBeNull();
    await renewal.look();
    expect(renewal.next).toBeNull();
    Object.assign(now, { mark: "c", version: "0.9.2" });
    await renewal.look();
    expect(renewal.next).toBeNull();
    await renewal.look();
    expect(renewal.next).toBe("0.9.2");
    now.mark = "a";
    await renewal.look();
    expect(renewal.next).toBeNull();
  });

  test("the same version again is no reason to start again", async () => {
    const { now, program } = disk("a");
    const { renewal, notes } = renewalOf(program);
    await renewal.look();
    now.mark = "b";
    for (let i = 0; i < 4; i += 1) await renewal.look();
    expect(renewal.next).toBeNull();
    expect(now.asked).toBe(1);
    expect(notes).toEqual([]);
  });

  test("one that doesn't start is never taken, and said once", async () => {
    const { now, program } = disk("a");
    const { renewal, notes } = renewalOf(program);
    await renewal.look();
    Object.assign(now, { mark: "b", version: null });
    for (let i = 0; i < 4; i += 1) await renewal.look();
    expect(renewal.next).toBeNull();
    expect(notes).toHaveLength(1);
    // It was only slow to answer.
    now.version = "0.9.1";
    await renewal.look();
    expect(renewal.next).toBe("0.9.1");
  });

  test("a checkout never renews, and a terminal's listener only says so", async () => {
    const source = renewalOf(null).renewal;
    await source.look();
    expect(source.state).toEqual({ version: "0.9.0", renews: false });
    const { now, program } = disk("a");
    const { renewal, notes } = renewalOf(program, false);
    await renewal.look();
    Object.assign(now, { mark: "b", version: "0.9.1" });
    await renewal.look();
    await renewal.look();
    expect(renewal.state).toEqual({ version: "0.9.0", next: "0.9.1", renews: false });
    expect(notes[0]).toContain("until you start it again");
  });
});

test("only launchd's own job and systemd's own service start again", () => {
  expect(startsAgain({ XPC_SERVICE_NAME: "dev.abyssinia.wake" }, "")).toBe(true);
  expect(startsAgain({ XPC_SERVICE_NAME: "application.com.apple.Terminal.1" }, "")).toBe(false);
  expect(startsAgain({}, "")).toBe(false);
  const user = "0::/user.slice/user-1000.slice/user@1000.service/app.slice";
  expect(startsAgain({}, `${user}/wake.service\n`)).toBe(true);
  expect(startsAgain({}, `${user}/gnome-terminal-server.service\n`)).toBe(false);
});

describe("programOnDisk", () => {
  const made: string[] = [];
  afterEach(async () => {
    for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
  });
  const folder = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "wake-renewal-"));
    made.push(dir);
    return dir;
  };
  const answers = (stdout: string, code = 0) => {
    const asked: string[][] = [];
    const run: Exec = async (cmd) => {
      asked.push(cmd);
      return { code, stdout, stderr: "" };
    };
    return { run, asked };
  };

  test("a single file is another once it is replaced, and is asked itself", async () => {
    const file = join(await folder(), "wakectl");
    const { run, asked } = answers("0.9.1\n");
    const mode = { mode: 0o755 };
    const program = programOnDisk(run, "binary", file, "/$bunfs/root/wakectl");
    expect(program?.mark()).toBeNull();
    await writeFile(file, "one", mode);
    const before = program?.mark();
    expect(program?.mark()).toBe(before ?? "");
    await writeFile(`${file}.new`, "two", mode);
    await rename(`${file}.new`, file);
    expect(program?.mark()).not.toBe(before);
    expect(await program?.version()).toBe("0.9.1");
    expect(asked).toEqual([[file, "--version"]]);
    // One that nobody may start is none.
    await chmod(file, 0o644);
    expect(program?.mark()).toBeNull();
  });

  test("an installed package needs Bun, its script and its package.json, and is asked through Bun", async () => {
    const dir = await folder();
    await mkdir(join(dir, "src"));
    const script = join(dir, "src", "cli.ts");
    const { run, asked } = answers("0.9.1");
    const bun = join(dir, "bun");
    await writeFile(bun, "", { mode: 0o755 });
    await writeFile(script, "");
    const program = programOnDisk(run, "global", bun, script);
    expect(program?.mark()).toBeNull();
    await writeFile(join(dir, "package.json"), "{}");
    expect(program?.mark()).not.toBeNull();
    await program?.version();
    expect(asked).toEqual([[bun, script, "--version"]]);
    for (const file of [script, join(dir, "package.json")]) {
      await chmod(file, 0o000);
      expect(program?.mark()).toBeNull();
      await chmod(file, 0o644);
      expect(program?.mark()).not.toBeNull();
    }
    await rm(script);
    expect(program?.mark()).toBeNull();
  });

  test("anything but a version is no answer", async () => {
    const of = (stdout: string, code?: number) =>
      programOnDisk(answers(stdout, code).run, "binary", "/w", undefined)?.version();
    expect(await of("0.9.1", 1)).toBeNull();
    expect(await of("Killed: 9")).toBeNull();
    const broken: Exec = async () => {
      throw new Error("ENOENT");
    };
    expect(await programOnDisk(broken, "binary", "/w", undefined)?.version()).toBeNull();
    expect(programOnDisk(broken, "source", "/bun", "/c/src/cli.ts")).toBeNull();
  });
});
