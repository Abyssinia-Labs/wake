// What Wake sees of a check's yes on staging, from the answer to the app.
// Beside the test's proof (for-check.ts) and never instead of it: whether
// there is one is said in this machine's log alone, and the answer is the
// same either way.
import { type Config, incidentsAllowed, type PairedApp } from "../config";
import type { Summons } from "../contract";
import { messageOf } from "../log";
import type { RunOptions } from "../run";
import { deliver } from "./deliver";
import { look } from "./request";
import { type StagingRequest, type StagingSetting, stagingFor } from "./staging";

/** All of it, however many addresses there are, and what it leaves for sending it and for the answer. */
const LOOK_MS = 5 * 60_000;
const ANSWER_MS = 2 * 60_000;

/** Where Wake may look for this summons, as `config` has it. */
export function stagingOf(config: Config, app: PairedApp, summons: Summons): StagingSetting[] {
  const { repo = "" } = summons;
  if (!incidentsAllowed(config, app.domain, repo)) return [];
  return stagingFor(config.staging[app.domain] ?? [], repo);
}

export type LookWork = typeof look;

export async function lookAnswer(
  summons: Summons,
  app: PairedApp,
  request: StagingRequest,
  o: RunOptions,
  work: LookWork = look,
): Promise<void> {
  const { base = "", commit = "", staging } = summons;
  const { left, signal } = o;
  // As its owner has it now: they may have taken it back since the check began.
  const settings = stagingOf((await o.readConfig?.()) ?? o.config, app, summons);
  if (settings.length === 0 || !left) return;
  const over = (): boolean => signal?.aborted === true || left() <= 0;
  const say = (line: string): void => o.onEvent?.(line);
  // A staging that hangs costs what it would have shown, and never the check's yes.
  const until = Date.now() + Math.min(LOOK_MS, left() - ANSWER_MS);
  const seen = await work({
    settings,
    ...(staging === undefined ? {} : { named: staging }),
    base,
    commit,
    request,
    left: () => until - Date.now(),
    ...(signal ? { signal } : {}),
    say,
    // A yes stands without it, whatever went wrong here.
  }).catch((error: unknown) => {
    say(`looking at staging stopped: ${messageOf(error)}`);
    return { none: "Wake hit an error on this machine" };
  });
  if (over()) return;
  if ("none" in seen) return say(`nothing from staging: ${seen.none}`);
  const { proof } = seen;
  const was = proof.before ? `${proof.before.status} without the fix, ` : "";
  const saw = `staging, ${proof.name}: ${was}${proof.after.status} with it`;
  await deliver(proof, saw, summons, app, o, over);
}
