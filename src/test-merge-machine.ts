// A listener's Merges on a machine of the test's own, for the merge tests:
// its clock, its config and what `wakectl merges` would show there.
import { type Config, defaults } from "./config";
import type { MergePlace } from "./merge/lists";
import { Merges, type MergesDeps } from "./merge/merges";
import type { Shown } from "./merge/shown";
import { fix, MADE } from "./test-merge";
import { fakeAsked, fakeUpdates, published } from "./test-merge-updates";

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

/** A machine whose clock the test moves; `over` replaces a part of it. */
export function machine(
  github: MergesDeps["github"],
  config = allowing(),
  over: Partial<MergesDeps> = {},
) {
  const state = { now: 1_000_000, config, paused: false };
  const notes: string[] = [];
  const shown: Shown[] = [];
  const merges = new Merges({
    github,
    updates: fakeUpdates().hub,
    asked: fakeAsked(),
    registry: published,
    readConfig: async () => state.config,
    isPaused: () => state.paused,
    show: async (one) => void shown.push(one),
    note: (line) => notes.push(line),
    now: () => state.now,
    callMs: 20,
    ...over,
  });
  /** The listener's tick, `after` that long, and all that comes of it. */
  const tick = async (live: Record<string, MergePlace>, after = 0): Promise<void> => {
    state.now += after;
    merges.look(state.config, new Map(Object.entries(live)));
    await Bun.sleep(2);
  };
  return { state, notes, shown, tick };
}

export const MINUTE = 60_000;
export const no = (why: string) => [["row1", { merged: false, why }]] as unknown;
export const yes = [["row1", { merged: true, commit: MADE }]] as unknown;
