// After an update the listener still runs the version it was started as,
// until something starts it again. It sees by itself that its program was
// replaced, and ends once no run is going (listener.ts): the LaunchAgent or
// systemd service that keeps it running then starts the new one. Whoever put
// the new one there needn't know what is going on in here, and can't: a
// claim, a refusal or a merge under way is in no file. (WAK-42)
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Exec } from "./exec";
import type { InstallKind } from "./install-kind";
import { LABEL, programArguments } from "./launchd";
import { note } from "./log";
import type { ListenerState } from "./state";
import { UNIT } from "./systemd";

/** The copy of Wake on this machine's disk that the listener was started from. */
export type Program = {
  /**
   * Another value once it is another copy; null while there is none. Not
   * awaited, so the listener can ask it in the very step it ends in.
   */
  mark: () => string | null;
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
  // All that has to be there for it to start: the single file, or Bun, the
  // script it runs and the package around that.
  const files =
    kind === "global" && script
      ? [execPath, script, join(dirname(script), "..", "package.json")]
      : [execPath];
  const command = programArguments(execPath, script).slice(0, -1);
  return {
    mark: () => {
      try {
        accessSync(execPath, constants.X_OK);
        for (const file of files.slice(1)) accessSync(file, constants.R_OK);
        return files
          .map((file) => statSync(file))
          .map((found) => `${found.ino}:${found.size}:${found.mtimeMs}`)
          .join(" ");
      } catch {
        return null;
      }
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
  /** The copy this listener is, once it was asked its version: it may have been replaced before the first look. */
  private own: string | null = null;
  /** Another copy, seen on the last look: asked only when the next look finds the same. */
  private seen: string | null = null;
  /** The copy that waits to take over, and its version. */
  private ready: { mark: string; version: string } | null = null;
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
    return this.ready?.version ?? null;
  }

  /** The same, if that very copy is still there: asked before the listener ends for it. */
  confirm(): string | null {
    if (this.ready && this.o.program?.mark() !== this.ready.mark) this.ready = null;
    return this.next;
  }

  /** What `wakectl status` and `doctor` read of it (state.ts). */
  get state(): Pick<ListenerState, "version" | "next" | "renews"> {
    return {
      version: this.o.current,
      renews: this.o.renews && this.o.program !== null,
      ...(this.ready ? { next: this.ready.version } : {}),
    };
  }

  /** On each of the listener's ticks. */
  async look(): Promise<void> {
    const { program } = this.o;
    if (!program || this.looking) return;
    this.looking = true;
    try {
      const mark = program.mark();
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
    // Replaced again while it was asked: the next look begins anew.
    if (program.mark() !== mark) return;
    if (version === null) {
      if (this.refused !== mark) {
        say(
          "The Wake installed now doesn't answer with its version, so this listener goes on as it is.",
        );
      }
      this.refused = mark;
      return;
    }
    if (version === this.o.current) {
      this.own = mark;
      this.seen = null;
      return;
    }
    this.ready = { mark, version };
    say(
      this.o.renews
        ? `Wake ${version} is installed: this listener, ${this.o.current}, starts again as that once no run is going.`
        : `Wake ${version} is installed: this listener is ${this.o.current} until you start it again.`,
    );
  }
}
