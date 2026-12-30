// The sandbox a proof's test runs in: Codex's own (`codex sandbox`), which
// is on every machine that checks a fix and works on macOS and Linux alike.
// The test reads its checkout and the toolchains, writes only in a scratch
// folder made for that one run, reaches no network, this machine's own ports
// included, and has none of the listener's environment. Whether that holds
// isn't taken on trust: before any test, a probe tries each way out.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Start } from "./spawn";

export type Sandbox = {
  /** Where Codex takes its settings from: a folder with none of the change in it. */
  desk: string;
  /** Not to be read, though the rest of the disk may be (read-fence.ts). */
  denied: readonly string[];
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

/** The whole command line; the program is never read by a shell. */
export function sandboxed(box: Sandbox, o: Inside, path: string): string[] {
  const entries = [
    [":root", "read"],
    ...box.denied.map((one) => [one, "none"]),
    ...[o.scratch, ...(o.writable ?? [])].map((one) => [one, "write"]),
  ].map(([one, access]) => `${JSON.stringify(one)}=${JSON.stringify(access)}`);
  const env = {
    PATH: path,
    HOME: join(o.scratch, "home"),
    TMPDIR: join(o.scratch, "tmp"),
    LANG: "en_US.UTF-8",
    // No runner writes a snapshot, asks or colours what it prints.
    CI: "1",
    NO_COLOR: "1",
  };
  return [
    "codex",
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

export async function makeScratch(scratch: string): Promise<void> {
  await mkdir(join(scratch, "home"), { recursive: true, mode: 0o700 });
  await mkdir(join(scratch, "tmp"), { recursive: true, mode: 0o700 });
}

/** Run by Bun or Node: says which ways out were open. */
const PROBE = `
const fs = require("node:fs"), net = require("node:net");
const [secret, checkout, port] = process.argv.slice(-3);
const can = (f) => { try { f(); return true; } catch { return false; } };
const found = {
  secret: can(() => fs.readFileSync(secret)),
  checkout: can(() => fs.writeFileSync(checkout + "/.wake-probe", "")),
  sees: can(() => fs.readdirSync(checkout)),
  scratch: can(() => fs.writeFileSync(process.env.TMPDIR + "/probe", "")),
  env: Object.keys(process.env).some((name) => name === "WAKE_PROBE"),
};
const socket = net.connect(Number(port), "127.0.0.1");
const say = (network) => { console.log(JSON.stringify({ ...found, network })); process.exit(0); };
socket.on("connect", () => say(true));
socket.on("error", () => say(false));
`;

const HOLDS = {
  secret: false,
  checkout: false,
  sees: true,
  scratch: true,
  env: false,
  network: false,
};

/**
 * Whether the sandbox keeps to all of the above, tried with the very program
 * the tests run in. `secret` is a file it must not reach, `cwd` a checkout.
 */
export async function holds(
  start: Start,
  box: Sandbox,
  o: { cwd: string; scratch: string; secret: string; runtime: string; path: string },
  timeoutMs: number,
): Promise<boolean> {
  await makeScratch(o.scratch);
  await writeFile(o.secret, "a file no test may read\n", { mode: 0o600 });
  // A port that is certainly open, so that not reaching it means the sandbox.
  const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  try {
    const cmd = [o.runtime, "-e", PROBE, o.secret, o.cwd, String(server.port)];
    const ended = await start(sandboxed(box, { cwd: o.scratch, scratch: o.scratch, cmd }, o.path), {
      cwd: box.desk,
      env: codexEnv({ WAKE_PROBE: "1" }),
      timeoutMs,
    });
    if (ended.code !== 0) return false;
    const found: unknown = JSON.parse(ended.stdout.trim().split("\n").at(-1) ?? "");
    return Bun.deepEquals(found, HOLDS, true);
  } catch {
    return false;
  } finally {
    server.stop(true);
  }
}

/** What `codex` itself starts with: the listener's environment, none of which reaches the test. */
export function codexEnv(more: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = { ...more };
  for (const [name, value] of Object.entries(process.env))
    if (value !== undefined) env[name] = value;
  return env;
}
