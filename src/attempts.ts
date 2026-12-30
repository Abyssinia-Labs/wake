// How many runs each incident has had on this machine, kept across restarts:
// two and no more (WAK-31), so a fix that doesn't work reaches a person
// instead of a third try. Unlike Wake's other lists, one that can't be read
// refuses the run: an empty answer would hand out the attempts again.
import { readFile } from "node:fs/promises";
import { writeJson } from "./config";
import { Shareable } from "./errors";

type Kept = Record<string, number[]>;

/** Past this an incident's count is dropped: the app has long closed it. */
const KEEP_MS = 90 * 24 * 60 * 60_000;

async function read(file: string): Promise<Kept> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return {};
    throw unreadable();
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw unreadable();
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw unreadable();
  const kept: Kept = {};
  for (const [key, times] of Object.entries(raw)) {
    if (!Array.isArray(times) || !times.every((at) => typeof at === "number")) throw unreadable();
    kept[key] = times;
  }
  return kept;
}

function unreadable(): Shareable {
  return new Shareable(
    "Wake couldn't read how many attempts this incident has had, so it won't start another.",
  );
}

// Two incidents can start at once, and each writes the whole file.
let turn: Promise<unknown> = Promise.resolve();

/** Counts a run of `key` that is about to start: which one it is, or null when it has had `most`. */
export function takeAttempt(
  file: string,
  key: string,
  most: number,
  now: number,
): Promise<number | null> {
  const mine = turn.then(async () => {
    const kept = await read(file);
    const before = kept[key] ?? [];
    if (before.length >= most) return null;
    const next: Kept = { [key]: [...before, now] };
    for (const [other, times] of Object.entries(kept)) {
      if (other !== key && times.some((at) => at > now - KEEP_MS)) next[other] = times;
    }
    await writeJson(file, next);
    return before.length + 1;
  });
  turn = mine.catch(() => undefined);
  return mine;
}

/** How many runs `key` has had, for refusing one before anything is made for it. */
export async function attemptsMade(file: string, key: string): Promise<number> {
  return (await read(file))[key]?.length ?? 0;
}
