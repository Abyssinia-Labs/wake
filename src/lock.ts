// A lock one process holds and no other can take, and that the system lets
// go the moment its holder is gone, crashed or killed: an exclusive
// transaction on an empty SQLite file, which SQLite keeps with the kernel's
// own file locks. A lock file with a process id in it would need guessing
// whether that process is still the same one.
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type Held = { release: () => void };

/** Those held here: one that is garbage collected would be let go. */
const held = new Set<Database>();

/** Takes the lock `file`, waiting up to `waitMs` for it; null when someone else keeps it. */
export function hold(file: string, waitMs = 0): Held | null {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const db = new Database(file, { create: true });
  try {
    db.run(`PRAGMA busy_timeout = ${waitMs}`);
    db.run("BEGIN EXCLUSIVE");
  } catch (error) {
    db.close();
    if ((error as { code?: unknown }).code === "SQLITE_BUSY") return null;
    throw error;
  }
  held.add(db);
  return {
    release: () => {
      if (held.delete(db)) db.close();
    },
  };
}
