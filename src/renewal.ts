// After an update the listener still runs the version it was started as,
// until something starts it again. It sees by itself that its program was
// replaced, and ends once no run is going (listener.ts): the LaunchAgent or
// systemd service that keeps it running then starts the new one. Whoever put
// the new one there needn't know what is going on in here, and can't: a
// claim, a refusal or a merge under way is in no file. (WAK-42)
import { readFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Exec } from "./exec";
import type { InstallKind } from "./install-kind";
import { LABEL, programArguments } from "./launchd";
import { note } from "./log";
import type { ListenerState } from "./state";
import { UNIT } from "./systemd";

/** The copy of Wake on this machine's disk that the listener was started from. */
export type Program = {
  /** Another value once it is another copy, cheap enough for every look; null while there is none. */
  mark: () => Promise<string | null>;
  /** What it answers when asked its version; null when it doesn't start. */
  version: () => Promise<string | null>;
};

const VERSION = /^\d+\.\d+\.\d+$/;
const ANSWER_MS = 15_000;

/** Null for a checkout: its files change while somebody works on them. */
export function programOnDisk(
  run: Exec,
  kind: InstallKind,
  execPath: string,
  script: string | undefined,
): Program | null {
  if (kind === "source") return null;
  // A single file is its own mark; an installed package's is its package.json.
  const file = kind === "global" && script ? join(dirname(script), "..", "package.json") : execPath;
  const command = programArguments(execPath, script).slice(0, -1);
  return {
    mark: async () => {
      const found = await stat(file).catch(() => null);
      return found ? `${found.ino}:${found.size}:${found.mtimeMs}` : null;
    },
    version: async () => {
      const said = await run([...command, "--version"], { timeoutMs: ANSWER_MS }).catch(() => null);
      const version = said?.stdout.trim() ?? "";
      return said?.code === 0 && VERSION.test(version) ? version : null;
    },
  };
}

/**
 * Whether something starts this very process again when it ends: launchd
 * names its job in the environment, and systemd puts a service in a cgroup
 * named for it. One started in a terminal would just be gone.
 */
export function startsAgain(
  env: NodeJS.ProcessEnv = process.env,
  cgroup: string = ownCgroup(),
): boolean {
  if (env.XPC_SERVICE_NAME === LABEL) return true;
  return cgroup.split("\n").some((line) => line.endsWith(`/${UNIT}`));
}

function ownCgroup(): string {
  try {
    return readFileSync("/proc/self/cgroup", "utf8");
  } catch {
    return "";
  }
}

export class Renewal {
  /** The copy this listener is, as far as its version goes. */
  private own: string | null = null;
  /** Another copy, seen on the last look: taken only when the next look finds the same. */
  private seen: string | null = null;
  private ready: string | null = null;
  private looking = false;
  private refused: string | null = null;

  constructor(
    private readonly o: {
      program: Program | null;
      current: string;
      renews: boolean;
      note?: (line: string) => void;
    },
  ) {}

  /** The version that waits to take over; null while there is none. */
  get next(): string | null {
    return this.ready;
  }

  /** What `wakectl status` and `doctor` read of it (state.ts). */
  get state(): Pick<ListenerState, "version" | "next" | "renews"> {
    return {
      version: this.o.current,
      renews: this.o.renews && this.o.program !== null,
      ...(this.ready ? { next: this.ready } : {}),
    };
  }

  /** At the start, and on each of the listener's ticks. */
  async look(): Promise<void> {
    const { program } = this.o;
    if (!program || this.looking) return;
    this.looking = true;
    try {
      const mark = await program.mark();
      this.own ??= mark;
      const isSame = mark !== null && mark === this.seen;
      if (!isSame) this.ready = null;
      this.seen = mark === this.own ? null : mark;
      // One that was only just seen may still be on its way onto the disk.
      if (!isSame || this.ready) return;
      await this.meet(program, mark);
    } finally {
      this.looking = false;
    }
  }

  private async meet(program: Program, mark: string): Promise<void> {
    const say = this.o.note ?? note;
    const version = await program.version();
    if (version === null) {
      if (this.refused !== mark) {
        say("Another copy of Wake is installed but doesn't start, so this one goes on.");
      }
      this.refused = mark;
      return;
    }
    if (version === this.o.current) {
      this.own = mark;
      this.seen = null;
      return;
    }
    this.ready = version;
    say(
      this.o.renews
        ? `Wake ${version} is installed: this listener, ${this.o.current}, starts again as that once no run is going.`
        : `Wake ${version} is installed: this listener is ${this.o.current} until you start it again.`,
    );
  }
}
