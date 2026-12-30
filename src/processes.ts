// This machine's processes, by the system's own list (`ps`).
import { note } from "./log";

export type Listed = {
  pid: number;
  parent: number;
  group: number;
  /** When it began, in words that stay the same: always UTC, and always in English. */
  started: string;
};

/** Said once until it works again. */
let warned = false;

/** Every process, or null when they can't be listed. Never throws: a run's time limit may wait on it. */
export function processes(): Listed[] | null {
  let rows: Listed[] = [];
  try {
    const listed = Bun.spawnSync(["ps", "-axo", "pid=,ppid=,pgid=,lstart="], {
      env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
      stderr: "ignore",
      timeout: 5_000,
    });
    if (listed.exitCode === 0) {
      rows = listed.stdout
        .toString()
        .split("\n")
        .flatMap((line) => {
          const [, pid, parent, group, started] =
            line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S.*?)\s*$/) ?? [];
          return started
            ? [{ pid: Number(pid), parent: Number(parent), group: Number(group), started }]
            : [];
        });
    }
  } catch {
    // No `ps` here.
  }
  // A list without this very process isn't one.
  if (rows.some((row) => row.pid === process.pid)) {
    warned = false;
    return rows;
  }
  if (!warned) {
    note(
      "ps can't list this machine's processes, so Wake can end only a run's own program and its group, and starts no incident's run.",
    );
  }
  warned = true;
  return null;
}

/** Why an incident's run, which promises to leave nothing running, can't start here. */
export const NO_LIST =
  "Wake can't list this machine's processes (ps), so it couldn't end all that an incident's run starts, and starts none.";
