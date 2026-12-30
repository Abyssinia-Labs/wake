// What Wake sees of a check's yes on staging, from the answer to the app.
// Beside the test's proof (for-check.ts) and never instead of it: whether
// there is one is said in this machine's log alone, and the answer is the
// same either way.
import { type Config, incidentsAllowed, type PairedApp } from "../config";
import type { Summons } from "../contract";
import {
  type AnyProof,
  type PictureProof,
  type PictureProofSide,
  PROOF_NAME,
} from "../contract-prove";
import { messageOf } from "../log";
import { soon } from "../proc-end";
import type { RunOptions } from "../run";
import type { Answer } from "../verdict";
import { deliver } from "./deliver";
import { lookAtPage, type PictureSide, type Pictures } from "./picture";
import { look } from "./request";
import { scrubLine } from "./scrub";
import { type StagingSetting, stagingFor } from "./staging";
import type { WhereOptions } from "./which-staging";

/** All of it, however many addresses there are, and what it leaves for sending it and for the answer. */
const LOOK_MS = 5 * 60_000;
const ANSWER_MS = 2 * 60_000;
const TAKEN_BACK = "its owner took it back meanwhile, or there was no time left";

/** Where Wake may look for this summons, as `config` has it. */
export function stagingOf(config: Config, app: PairedApp, summons: Summons): StagingSetting[] {
  const { repo = "" } = summons;
  if (!incidentsAllowed(config, app.domain, repo)) return [];
  return stagingFor(config.staging[app.domain] ?? [], repo);
}

/** What makes each kind of proof; a test's own. */
export type LookWork = { request: typeof look; picture: typeof lookAtPage };
const REAL: LookWork = { request: look, picture: lookAtPage };

/** What the check's yes names to look at there. */
export type Named = Pick<Answer, "request" | "picture">;
type Ready = { proof: AnyProof; saw: string } | { none: string };

/** The app's own ids for what was photographed; the one without the fix may be missing, never the other. */
async function sent(
  { detail, before, after }: Pictures,
  path: string,
  o: RunOptions,
  still: () => Promise<boolean>,
): Promise<PictureProof | null> {
  const upload = async (one: PictureSide): Promise<PictureProofSide | null> => {
    // Asked before each goes out, not only before the proof that names them.
    const picture = (await still()) ? ((await o.picture?.(one.jpeg)) ?? null) : null;
    return picture === null ? null : { commit: one.commit, picture };
  };
  const fix = await upload(after);
  if (!fix) return null;
  const old = before ? await upload(before) : null;
  const name = scrubLine(path, [], PROOF_NAME);
  const proof: PictureProof = {
    what: "picture",
    name,
    detail,
    ...(old ? { before: old } : {}),
    after: fix,
  };
  return proof;
}

export async function lookAnswer(
  summons: Summons,
  app: PairedApp,
  named: Named,
  o: RunOptions,
  work: LookWork = REAL,
): Promise<void> {
  const { base = "", commit = "", staging } = summons;
  const { request, picture } = named;
  const { signal } = o;
  if (!o.left || (!request && !picture)) return;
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
  const over = (): boolean => signal?.aborted === true || (o.left?.() ?? 0) <= 0;

  /** One kind of proof, from the owner's setting to the app. */
  const one = async (
    what: string,
    may: (setting: StagingSetting) => boolean,
    make: (o: WhereOptions, still: () => Promise<boolean>) => Promise<Ready>,
    /** What to say where none of them will do. */
    without?: (all: readonly StagingSetting[]) => Ready | null,
  ): Promise<void> => {
    let settings: StagingSetting[] = [];
    // Which of them it was about isn't in a proof, so all of them have to be there still.
    const still = async (): Promise<boolean> =>
      (await soon(Promise.all(settings.map(listed)), left(), [false])).every((yes) => yes);
    const looking = async (): Promise<Ready | null> => {
      const all = await now();
      settings = all.filter(may);
      if (settings.length === 0) return without?.(all) ?? null;
      const where = {
        settings,
        listed,
        ...(staging === undefined ? {} : { named: staging }),
        ...{ base, commit, left, say },
        ...(signal ? { signal } : {}),
      };
      return await make(where, still);
    };
    const ready = await soon(looking(), left(), late).catch((error: unknown) => {
      say(`looking at staging stopped: ${messageOf(error)}`);
      return { none: "Wake hit an error on this machine" };
    });
    if (ready === null || signal?.aborted) return;
    if ("none" in ready) return say(`${what}: ${ready.none}`);
    if (!(await still())) return say(`${what}: ${TAKEN_BACK}`);
    await deliver(ready.proof, ready.saw, summons, app, o, over, still);
  };

  if (request) {
    await one(
      "nothing from staging",
      () => true,
      async (where) => {
        const seen = await work.request({ ...where, request });
        if ("none" in seen) return seen;
        const { proof } = seen;
        const was = proof.before ? `${proof.before.status} without the fix, ` : "";
        return { proof, saw: `staging, ${proof.name}: ${was}${proof.after.status} with it` };
      },
    );
  }
  if (picture && !over()) {
    await one(
      "no picture from staging",
      (setting) => setting.pictures === true && (!picture.signedIn || setting.signIn !== undefined),
      async (where, still) => {
        const { path, signedIn } = picture;
        const made = await work.picture({ ...where, path, signedIn });
        if ("none" in made) return made;
        if (!(await still())) return { none: TAKEN_BACK };
        const proof = await sent(made.seen, path, o, still);
        if (!proof) return { none: "the app takes none, or couldn't be reached" };
        const sides = proof.before ? "without the fix and with it" : "with the fix";
        return { proof, saw: `staging, a picture of ${proof.name} ${sides}` };
      },
      (all) =>
        all.some((setting) => setting.pictures)
          ? { none: "the page needs a sign-in, and Wake has no account for it" }
          : null,
    );
  }
}
