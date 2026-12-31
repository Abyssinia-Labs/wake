// Merges as the listener runs it: gh from Wake's own folder, the config on
// this machine's disk, and held while Wake is paused.
import { existsSync } from "node:fs";
import { loadConfig, type Paths } from "../config";
import { note } from "../log";
import { askedIn } from "./asked";
import { ghIn } from "./gh";
import { github } from "./github";
import { githubUpdates } from "./github-update";
import { Merges } from "./merges";
import { npmRegistry } from "./registry";
import { mergesFile, show } from "./shown";

export function listenerMerges(p: Paths, stopping: () => boolean, onIdle: () => void): Merges {
  return new Merges({
    github: github(ghIn(p.home)),
    updates: githubUpdates(ghIn(p.home)),
    asked: askedIn(p),
    registry: npmRegistry(),
    readConfig: loadConfig,
    isPaused: () => stopping() || existsSync(p.paused),
    show: (one) => show(mergesFile(p), one),
    note,
    onIdle,
  });
}
