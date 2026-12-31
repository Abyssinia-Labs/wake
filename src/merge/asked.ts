// When GitHub was asked to bring a pull request up to date, in
// `refreshes.json` in Wake's folder. Written down before GitHub is asked: it
// says yes at once and does it later, so after a lost answer or a restart
// nothing else would say that it was asked (updates.ts).
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Paths, writeJson } from "../config";
import { isCommit, isRecord } from "../contract";
import { oneAtATime } from "../turns";

/** `head`: the commit the pull request was at then. */
export type Ask = { head: string; at: number };

/** What was kept can't be read, so nobody knows how often GitHub was asked. Its message says what to do. */
export class HistoryUnread extends Error {
  constructor(file: string) {
    super(
      `Wake can't read how often it asked GitHub to bring pull requests up to date. Remove ${file}, and it counts anew`,
    );
  }
}

/** By pull request, `owner/name#12`. Each throws HistoryUnread when what was kept can't be read. */
export type Asked = {
  /** Oldest first. */
  of(pull: string): Promise<Ask[]>;
  /** Those of a pull request that `keeps` answers false for go, once they are a day old. */
  add(pull: string, ask: Ask, keeps: (pull: string) => boolean): Promise<void>;
};

const DAY_MS = 24 * 60 * 60_000;

const isAsk = (v: unknown): v is Ask =>
  isRecord(v) && isCommit(v.head) && typeof v.at === "number" && Number.isFinite(v.at);

async function read(file: string): Promise<Map<string, Ask[]>> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    // Nothing was ever asked.
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return new Map();
    throw new HistoryUnread(file);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new HistoryUnread(file);
  }
  if (!isRecord(raw)) throw new HistoryUnread(file);
  return new Map(
    Object.entries(raw).map(([pull, asks]) => {
      if (!Array.isArray(asks) || !asks.every(isAsk)) throw new HistoryUnread(file);
      return [pull, asks];
    }),
  );
}

export function askedIn(p: Pick<Paths, "home">): Asked {
  const file = join(p.home, "refreshes.json");
  return {
    of: async (pull) => (await read(file)).get(pull) ?? [],
    add: (pull, ask, keeps) =>
      oneAtATime(file, async () => {
        const all = await read(file);
        for (const [other, asks] of all) {
          const isOld = asks.every((one) => ask.at - one.at > DAY_MS);
          if (other !== pull && isOld && !keeps(other)) all.delete(other);
        }
        all.set(pull, [...(all.get(pull) ?? []), ask]);
        await writeJson(file, Object.fromEntries(all));
      }),
  };
}
