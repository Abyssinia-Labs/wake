// The counts that limit runs (the day's in daily-ledger.ts, an incident's in
// attempts.ts): times by name, in a file of Wake's own. A limit is only as
// good as its count, so each change reads the file afresh, under a lock no
// second Wake can hold at once, and replaces it whole. A file that can't be
// read or written throws, and the caller starts nothing: an empty answer
// would hand out the day, or the attempts, again.
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

export type Counts = Record<string, number[]>;

/** Held for a few writes at most, so one this old is a Wake's that died holding it. */
const STALE_MS = 10_000;

export function readCounts(file: string): Counts {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    // Nothing counted yet; anything else is a count Wake can't see.
    if ((error as { code?: unknown }).code === "ENOENT") return {};
    throw error;
  }
  const raw: unknown = JSON.parse(text);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`${file} isn't a list of counts.`);
  }
  const counts: Counts = {};
  for (const [name, times] of Object.entries(raw)) {
    if (!Array.isArray(times) || !times.every((at) => typeof at === "number")) {
      throw new Error(`${file} has a count that isn't one.`);
    }
    counts[name] = times;
  }
  return counts;
}

function lock(path: string): void {
  try {
    closeSync(openSync(path, "wx", 0o600));
  } catch (error) {
    if ((error as { code?: unknown }).code !== "EEXIST") throw error;
    if (Date.now() - statSync(path).mtimeMs < STALE_MS) {
      throw new Error("Another Wake is counting right now.");
    }
    unlinkSync(path);
    closeSync(openSync(path, "wx", 0o600));
  }
}

/**
 * One change to a file of counts: `change` says what to keep, or null to
 * leave the file as it is. All of it at once, and nothing else in between.
 */
export function changeCounts(file: string, change: (counts: Counts) => Counts | null): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const held = `${file}.lock`;
  lock(held);
  try {
    const next = change(readCounts(file));
    if (!next) return;
    const part = `${file}.${process.pid}.part`;
    writeFileSync(part, `${JSON.stringify(next)}\n`, { mode: 0o600 });
    renameSync(part, file);
  } finally {
    unlinkSync(held);
  }
}
