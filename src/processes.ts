// This machine's processes, by the system's own list (`ps`), asked for
// without holding anything else up: a listing that hangs is killed and
// counts as none, and there are never two at once.
import { Shareable } from "./errors";
import { note } from "./log";

export type Listed = {
  pid: number;
  parent: number;
  group: number;
  /** When it began, in words that stay the same: always UTC, and always in English. */
  started: string;
};

/** The longest anything waits for a listing. */
export const LIST_MS = 2_000;

/** What there was at `at`, whenever the answer came. */
export type Look = { at: number; rows: Listed[] };
type Listing = Promise<Look | null>;

/** The last `ps`: one that even SIGKILL hasn't ended yet leaves no room for another. */
let last: { readonly exitCode: number | null; readonly signalCode: string | null } | undefined;
let current: Listing | null = null;
let next: Listing | null = null;
/** Said once until it works again. */
let warned = false;

/** `work`, or null after `LIST_MS`. */
async function inTime<T>(work: Promise<T>, late: () => void = () => {}): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const over = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      late();
      resolve(null);
    }, LIST_MS);
  });
  try {
    return await Promise.race([work, over]);
  } finally {
    clearTimeout(timer);
  }
}

async function list(): Listing {
  const at = Date.now();
  let rows: Listed[] = [];
  try {
    if (last && last.exitCode === null && last.signalCode === null) return null;
    const ps = Bun.spawn(["ps", "-axo", "pid=,ppid=,pgid=,lstart="], {
      env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    });
    last = ps;
    const done = Promise.all([new Response(ps.stdout).text(), ps.exited]);
    // Not asked first: one that hangs may not listen.
    const [text, code] = (await inTime(done, () => ps.kill("SIGKILL"))) ?? ["", 1];
    if (code === 0) {
      rows = text.split("\n").flatMap((line) => {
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
    return { at, rows };
  }
  if (!warned) {
    note(
      "ps can't list this machine's processes, so Wake can end only a run's own program and its group, and starts no incident's run.",
    );
  }
  warned = true;
  return null;
}

/** A listing that begins after this call: the one under way may miss what the caller asks about. */
function begin(): Listing {
  if (!current) {
    current = list().finally(() => {
      current = null;
    });
    return current;
  }
  next ??= current.then(() => {
    next = null;
    return begin();
  });
  return next;
}

/** Every process as of now, or null when they can't be listed in `LIST_MS`. Never throws. */
export async function processes(): Listing {
  return await inTime(begin());
}

/** Why an incident's run, which promises to leave nothing running, can't start here. */
export const NO_LIST =
  "Wake can't list this machine's processes (ps), so it couldn't end all that an incident's run starts, and starts none.";

/** That refusal, once the agent was to start: none worked on it, so it is no attempt (run.ts). */
export class CannotList extends Shareable {
  constructor() {
    super(NO_LIST);
  }
}
