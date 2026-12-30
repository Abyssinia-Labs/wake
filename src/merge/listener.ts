// Merges as the listener runs it: gh from Wake's own folder, the config and
// the list on this machine's disk, and held while Wake is paused.
import { existsSync } from "node:fs";
import { loadConfig, type Paths } from "../config";
import { note } from "../log";
import { ghIn, github } from "./github";
import { keepMerge, mergesFile, readKept } from "./kept";
import { Merges } from "./merges";

export function listenerMerges(p: Paths, stopping: () => boolean): Merges {
  const file = mergesFile(p);
  return new Merges({
    github: github(ghIn(p.home)),
    readConfig: loadConfig,
    isPaused: () => stopping() || existsSync(p.paused),
    kept: () => readKept(file),
    keep: (one) => keepMerge(file, one),
    note,
  });
}
