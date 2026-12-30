// What Wake sees of a check's yes on staging, from the answer to the app.
// Beside the test's proof (for-check.ts) and never instead of it: whether
// there is one is said in this machine's log alone, and the answer is the
// same either way.
import { type Config, incidentsAllowed, type PairedApp } from "../config";
import type { Summons } from "../contract";
import { messageOf } from "../log";
import { soon } from "../proc-end";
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
  const { signal } = o;
  if (!o.left) return;
  const say = (line: string): void => o.onEvent?.(line);
  // One end for all of it, reading the owner's settings and tokens included: a staging
  // or a disk that hangs costs what it would have shown, and never the check's yes.
  const until = Date.now() + Math.min(LOOK_MS, o.left() - ANSWER_MS);
  const left = (): number => until - Date.now();
  const late = { none: "there was no time left for it" };
  if (left() <= 0) return say(`nothing from staging: ${late.none}`);
  const now = async (): Promise<StagingSetting[]> =>
    stagingOf((await o.readConfig?.()) ?? o.config, app, summons);
  // Word for word: an address listed another way since is another consent.
  const listed = async (one: StagingSetting): Promise<boolean> =>
    (await now()).some((other) => Bun.deepEquals(other, one));
  let settings: StagingSetting[] = [];
  const looking = async (): Promise<Awaited<ReturnType<LookWork>> | null> => {
    settings = await now();
    if (settings.length === 0) return null;
    return await work({
      settings,
      listed,
      ...(staging === undefined ? {} : { named: staging }),
      base,
      commit,
      request,
      left,
      ...(signal ? { signal } : {}),
      say,
    });
  };
  const seen = await soon(looking(), left(), late).catch((error: unknown) => {
    say(`looking at staging stopped: ${messageOf(error)}`);
    return { none: "Wake hit an error on this machine" };
  });
  if (seen === null || signal?.aborted) return;
  if ("none" in seen) return say(`nothing from staging: ${seen.none}`);
  // Which of them it was about isn't in a proof, so all of them have to be there still.
  const still = async (): Promise<boolean> =>
    (await Promise.all(settings.map(listed))).every((one) => one);
  if (!(await soon(still(), left(), false))) {
    return say("nothing from staging: its owner took it back meanwhile, or there was no time left");
  }
  const { proof } = seen;
  const over = (): boolean => signal?.aborted === true || (o.left?.() ?? 0) <= 0;
  const was = proof.before ? `${proof.before.status} without the fix, ` : "";
  const saw = `staging, ${proof.name}: ${was}${proof.after.status} with it`;
  await deliver(proof, saw, summons, app, o, over, still);
}
