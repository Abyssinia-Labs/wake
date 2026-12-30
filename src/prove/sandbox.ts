// The sandbox a proof's test runs in: Codex's own (`codex sandbox`), which
// is on every machine that checks a fix and works on macOS and Linux alike.
// Its profile is a proof's alone and closed unless listed: the test reads
// its checkout, the program that runs it and what the system itself needs,
// writes only in a scratch folder made for that one run, reaches no network,
// this machine's own ports included, and has an environment made here.
// Whether that holds isn't taken on trust: before any test, a probe tries
// each way out (`holds`).
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { exists } from "../worktree";
import type { Start } from "./spawn";

export type Sandbox = {
  /** Codex itself, and a folder for its own files, made by `makeScratch`: none of its owner's settings or sign-in. */
  codex: string;
  codexHome: string;
  /** Where Codex takes its settings from: a folder with none of the change in it. */
  desk: string;
  /** What a test may read beside the system's own files. */
  reads: readonly string[];
};

export type Inside = {
  /** Where the command runs. */
  cwd: string;
  /** This run's own folder, for its home, its temporary files and its report. */
  scratch: string;
  /** Folders beside it that it may write too. */
  writable?: readonly string[];
  cmd: readonly string[];
};

const PROFILE = "wake-proof";
/** Open to a sandboxed program on its own, and other programs' files are in it. */
const SHARED_TMP = process.platform === "darwin" ? "/private/tmp" : "/tmp";

/** All of the environment a test has. */
export function testEnv(scratch: string, path: string): Record<string, string> {
  return {
    PATH: path,
    HOME: join(scratch, "home"),
    TMPDIR: join(scratch, "tmp"),
    LANG: "en_US.UTF-8",
    // No runner writes a snapshot, asks or colours what it prints.
    CI: "1",
    NO_COLOR: "1",
    // Node reads its settings from where it was installed.
    OPENSSL_CONF: "/dev/null",
  };
}

/** The whole command line; the program is never read by a shell. */
export function sandboxed(box: Sandbox, o: Inside, path: string): string[] {
  const entries = [
    [":minimal", "read"],
    [SHARED_TMP, "none"],
    ...[box.desk, ...box.reads].map((one) => [one, "read"]),
    ...[o.scratch, ...(o.writable ?? [])].map((one) => [one, "write"]),
  ].map(([one, access]) => `${JSON.stringify(one)}=${JSON.stringify(access)}`);
  // PWD, or the shell looks for it through folders it may not read.
  const env = { ...testEnv(o.scratch, path), PWD: box.desk };
  return [
    box.codex,
    "sandbox",
    "-c",
    `permissions.${PROFILE}.filesystem={${entries.join(",")}}`,
    "-c",
    `permissions.${PROFILE}.network.enabled=false`,
    "--permission-profile",
    PROFILE,
    "--cd",
    box.desk,
    "--",
    "/usr/bin/env",
    "-i",
    ...Object.entries(env).map(([name, value]) => `${name}=${value}`),
    // Not --cd: Codex would take the settings the change has there.
    "/bin/sh",
    "-c",
    'cd "$1" && shift && exec "$@"',
    "sh",
    o.cwd,
    ...o.cmd,
  ];
}

/**
 * What `codex` itself starts with: enough to find its parts, and none of the
 * listener's environment. Nothing of it reaches the test.
 */
export function codexEnv(box: Sandbox, more: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: join(box.codexHome, "home"),
    CODEX_HOME: box.codexHome,
    TMPDIR: join(box.codexHome, "tmp"),
    LANG: "en_US.UTF-8",
    ...more,
  };
}

/**
 * What a test's runtime needs to start: the program, and the libraries of
 * its own install. Homebrew's programs share theirs.
 */
export async function runtimeReads(runtime: string, home: string): Promise<string[]> {
  const install = dirname(dirname(runtime));
  const [prefix, inCellar] = runtime.split("/Cellar/");
  const libraries =
    prefix && inCellar
      ? ["Cellar", "opt", "lib"].map((one) => join(prefix, one))
      : // A `lib` right in the home is its owner's.
        install === home
        ? []
        : [join(install, "lib")];
  const there = await Promise.all(libraries.map(exists));
  return [runtime, ...libraries.filter((_, i) => there[i])];
}

export async function makeScratch(scratch: string): Promise<void> {
  await mkdir(join(scratch, "home"), { recursive: true, mode: 0o700 });
  await mkdir(join(scratch, "tmp"), { recursive: true, mode: 0o700 });
}

/** Run by Bun or Node: says which ways out were open. */
const PROBE = `
const fs = require("node:fs"), net = require("node:net");
const [files, folders, checkout, scratch, port] = process.argv.slice(-5);
const can = (f) => { try { f(); return true; } catch { return false; } };
const found = {
  read: JSON.parse(files).filter((one) => can(() => fs.readFileSync(one))),
  listed: JSON.parse(folders).filter((one) => can(() => fs.readdirSync(one))),
  checkout: can(() => fs.writeFileSync(checkout + "/.wake-probe", "")),
  sees: can(() => fs.readdirSync(checkout)),
  scratch: can(() => fs.writeFileSync(scratch + "/tmp/probe", "")),
  env: Object.keys(process.env).some((name) => name === "WAKE_PROBE"),
};
const socket = net.connect(Number(port), "127.0.0.1");
const say = (network) => { console.log(JSON.stringify({ ...found, network })); process.exit(0); };
socket.on("connect", () => say(true));
socket.on("error", () => say(false));
`;

export const HOLDS = {
  read: [],
  listed: [],
  checkout: false,
  sees: true,
  scratch: true,
  env: false,
  network: false,
};

export type Closed = {
  /** Folders nothing in may be read; a marker is put into each for the try. */
  markers: readonly string[];
  /** Files there already that may not be read, and folders that may not be listed. */
  files: readonly string[];
  folders: readonly string[];
};

/**
 * Whether the sandbox keeps to all of the above, tried with the very program
 * the tests run in, in the checkout `cwd`.
 */
export async function holds(
  start: Start,
  box: Sandbox,
  o: { cwd: string; scratch: string; closed: Closed; name: string; runtime: string; path: string },
  timeoutMs: number,
): Promise<boolean> {
  await makeScratch(o.scratch);
  const markers = [...new Set([...o.closed.markers, SHARED_TMP, tmpdir()])].map((one) =>
    join(one, o.name),
  );
  // A port that is certainly open, so that not reaching it means the sandbox.
  const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  try {
    for (const one of markers) {
      await writeFile(one, "a file no test may read\n", { mode: 0o600, flag: "wx" });
    }
    const files = JSON.stringify([...markers, ...o.closed.files]);
    const folders = JSON.stringify(o.closed.folders);
    const cmd = [o.runtime, "-e", PROBE, files, folders, o.cwd, o.scratch, String(server.port)];
    const ended = await start(sandboxed(box, { cwd: o.scratch, scratch: o.scratch, cmd }, o.path), {
      cwd: box.desk,
      env: codexEnv(box, { WAKE_PROBE: "1" }),
      timeoutMs,
    });
    if (ended.code !== 0) return false;
    const found: unknown = JSON.parse(ended.stdout.trim().split("\n").at(-1) ?? "");
    return Bun.deepEquals(found, HOLDS, true);
  } catch {
    return false;
  } finally {
    server.stop(true);
    for (const one of markers) await rm(one, { force: true });
  }
}
