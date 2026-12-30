// A listener's Merges on a machine of the test's own, for the merge tests:
// its clock, its config and the file it keeps its outcomes in.
import { type Config, defaults } from "./config";
import { fixKey, type KeptMerge } from "./merge/kept";
import { type MergePlace, Merges, type MergesDeps } from "./merge/merges";
import { fix, MADE } from "./test-merge";

export const DOMAIN = "acme.dev";
export const REPO = fix.repo;
const pairing = {
  domain: DOMAIN,
  app: "acme",
  agent: { id: "a1", name: "Claude" },
  httpBase: "https://acme.dev",
  pairedAt: 1,
};
export const allowing = (over: Partial<Config> = {}): Config => ({
  ...defaults(),
  apps: { [DOMAIN]: pairing, [`${DOMAIN}/codex`]: pairing },
  repos: { [DOMAIN]: [REPO] },
  incidents: { [DOMAIN]: [REPO] },
  merges: { [DOMAIN]: [REPO] },
  ...over,
});

/** A machine whose clock the test moves, with its own file of what it said. */
export function machine(github: MergesDeps["github"], config = allowing(), file: KeptMerge[] = []) {
  const state = { now: 1_000_000, config, paused: false, file };
  const notes: string[] = [];
  const merges = new Merges({
    github,
    readConfig: async () => state.config,
    isPaused: () => state.paused,
    kept: async () => state.file,
    keep: async (one) => {
      state.file = [
        ...state.file.filter((other) => fixKey(other.domain, other) !== fixKey(one.domain, one)),
        one,
      ];
    },
    note: (line) => notes.push(line),
    now: () => state.now,
  });
  /** The listener's tick, `after` that long, and all that comes of it. */
  const tick = async (live: Record<string, MergePlace>, after = 0): Promise<void> => {
    state.now += after;
    merges.look(state.config, new Map(Object.entries(live)));
    await Bun.sleep(2);
  };
  return { state, notes, tick };
}

export const MINUTE = 60_000;
export const no = (why: string) => [["row1", { merged: false, why }]] as unknown;
export const yes = [["row1", { merged: true, commit: MADE }]] as unknown;
