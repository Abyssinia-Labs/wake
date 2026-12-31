// When GitHub was asked to bring a pull request's commit up to date, in
// `refreshes.json` in Wake's folder. Written down before GitHub is asked: it
// says yes at once and does it later, so after a lost answer or a restart
// nothing else would say that it was asked (updates.ts).
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Paths, writeJson } from "../config";
import { isRecord } from "../contract";
import { oneAtATime } from "../turns";

export type Asked = {
  /** When, oldest first. */
  times(about: string): Promise<number[]>;
  add(about: string, at: number): Promise<void>;
};

/** Commits it is kept of: the ones asked about last. */
const KEEP = 100;

type Kept = [about: string, times: number[]];

async function read(file: string): Promise<Kept[]> {
  try {
    const raw: unknown = JSON.parse(await readFile(file, "utf8"));
    if (!isRecord(raw)) return [];
    return Object.entries(raw).flatMap(([about, times]): Kept[] =>
      Array.isArray(times) ? [[about, times.filter((at) => typeof at === "number")]] : [],
    );
  } catch {
    return [];
  }
}

export function askedIn(p: Pick<Paths, "home">): Asked {
  const file = join(p.home, "refreshes.json");
  const timesOf = (all: Kept[], about: string) => all.find(([one]) => one === about)?.[1] ?? [];
  return {
    times: async (about) => timesOf(await read(file), about),
    add: (about, at) =>
      oneAtATime(file, async () => {
        const all = await read(file);
        const others = all.filter(([one]) => one !== about).slice(1 - KEEP);
        const its: Kept = [about, [...timesOf(all, about), at]];
        await writeJson(file, Object.fromEntries([...others, its]));
      }),
  };
}
