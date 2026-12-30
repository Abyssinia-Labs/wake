// What Wake sees of a check's yes on staging, from the answer to the app.
// Beside the test's proof (for-check.ts) and never instead of it. A request
// that shows nothing is said in this machine's log alone. A page that the
// check named and Wake couldn't see takes the yes with it (incident-run.ts),
// unless no staging has the fix yet: often it gets there only once it is merged.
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
import type { Answer, PageNamed, Unlooked } from "../verdict";
import { accountsFor } from "./accounts";
import { deliver } from "./deliver";
import { lookAtPage, type PictureSide, type Pictures } from "./picture";
import { look } from "./request";
import { scrubLine } from "./scrub";
import { type StagingSetting, stagingFor } from "./staging";
import type { WhereOptions } from "./which-staging";

/** What was begun when its time ended, or somebody ended it, may still take to put its things away. */
const TIDY_MS = 4_000;
/** All of it, however many addresses there are, and what it leaves for sending it and for the answer. */
const LOOK_MS = 5 * 60_000;
export const ANSWER_MS = 2 * 60_000;
/** What the proof itself may take on its way, one that has to be sent again included. */
const PROOF_MS = 40_000;
const LATE = "there was no time left for it";
const HIT = "Wake hit an error on this machine";
const TAKEN_BACK = "its owner took it back meanwhile or stopped it, or there was no time left";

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
export type Named = Pick<Answer, "request"> & { picture: PageNamed | null };
/** `there` is what the app has of it before any proof, for the log. */
type Ready = ({ proof: AnyProof; saw: string } | { none: string }) & { there?: string };

type Sending = { left: () => number; signal: AbortSignal; still: () => Promise<boolean> };

/** The app's own ids for what was photographed; the one without the fix may be missing, never the other. */
async function sent(
  { detail, before, after }: Pictures,
  path: string,
  o: RunOptions,
  { left, signal, still }: Sending,
): Promise<({ proof: PictureProof } | { none: string }) & { there: string }> {
  let taken = 0;
  const upload = async (one: PictureSide, ends = signal): Promise<PictureProofSide | null> => {
    // Asked before each goes out, not only before the proof that names them.
    const picture = (await still()) ? ((await o.picture?.(one.jpeg, ends)) ?? null) : null;
    if (picture !== null) taken += 1;
    return picture === null ? null : { commit: one.commit, picture };
  };
  const fix = await upload(after);
  // An app takes one proof of a kind, so this one goes first, and only in time the proof doesn't need.
  const ms = left() - Math.min(PROOF_MS, left() / 2);
  const ends = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, ms))]);
  const old = fix && before ? await soon(upload(before, ends), ms, null, signal) : null;
  const there = ["", "one picture is with the app", "both pictures are with the app"][taken] ?? "";
  if (!(await still())) return { none: TAKEN_BACK, there };
  if (!fix) return { none: "the app takes none, or couldn't be reached", there };
  // One picture can't stand for two versions, and which it is nobody could tell.
  if (old?.picture === fix.picture) {
    return { none: "the app gave both pictures the same id", there };
  }
  const name = scrubLine(path, [], PROOF_NAME);
  const proof: PictureProof = {
    what: "picture",
    name,
    detail,
    ...(old ? { before: old } : {}),
    after: fix,
  };
  return { proof, there };
}

/** Why the page isn't seen, until it is, and whether that leaves the yes as it is. */
type Page = { why: string | null; unlooked?: Unlooked | undefined };
/** What became of the page a check named: Wake couldn't see it, or there was none to look at. */
export type Unseen = { none: string } | { unlooked: Unlooked };

/**
 * Where a page the checker names could be seen with the fix, and it is told of
 * pages only then (incident-run.ts): an app that names its staging means that
 * one, and Wake never opens another in its place.
 */
export function pagesFor(config: Config, app: PairedApp, summons: Summons): StagingSetting[] {
  const { staging } = summons;
  const named = staging === undefined ? undefined : URL.parse(staging)?.origin;
  return stagingOf(config, app, summons).filter(
    (one) => one.pictures && (staging === undefined || one.origin === named),
  );
}

/**
 * What kept Wake from seeing the page the check named; undefined when it saw
 * it, or none was named. Whatever goes wrong in here, the check still ends.
 */
export async function lookAnswer(
  summons: Summons,
  app: PairedApp,
  named: Named,
  o: RunOptions,
  work: LookWork = REAL,
): Promise<Unseen | undefined> {
  const page: Page = { why: LATE };
  // The checker wasn't asked for one then. It named one all the same, and nobody hears that it was seen.
  const pages = pagesFor(o.config, app, summons).length > 0;
  const picture = pages ? named.picture : null;
  try {
    if (named.picture && !pages) {
      o.onEvent?.("no picture from staging: its owner lets Wake take none there");
    }
    await lookNow(summons, app, { ...named, picture }, o, work, page);
  } catch (error) {
    page.why &&= HIT;
    try {
      o.onEvent?.(`looking at staging stopped: ${messageOf(error)}`);
    } catch {
      // A log that can't be written is no reason either.
    }
  }
  if (!named.picture) return undefined;
  if (!pages) return { unlooked: "not allowed" };
  if (page.unlooked) return { unlooked: page.unlooked };
  return page.why === null ? undefined : { none: page.why };
}

async function lookNow(
  summons: Summons,
  app: PairedApp,
  named: Named,
  o: RunOptions,
  work: LookWork,
  page: Page,
): Promise<void> {
  const { base = "", commit = "", staging } = summons;
  const { request, picture } = named;
  if (!o.left || (!request && !picture)) return;
  const say = (line: string): void => o.onEvent?.(line);
  // One end for all of it, reading the owner's settings and tokens included: a staging
  // or a disk that hangs costs what it would have shown, and never the check's yes.
  const until = Date.now() + Math.min(LOOK_MS, o.left() - ANSWER_MS);
  const left = (): number => until - Date.now();
  const late: Ready = { none: LATE };
  if (left() <= 0) return say(`nothing from staging: ${LATE}`);
  const time = AbortSignal.timeout(left());
  // What is running hears it, and nothing begins after it.
  const signal = o.signal ? AbortSignal.any([time, o.signal]) : time;
  const now = async (): Promise<StagingSetting[]> =>
    stagingOf((await o.readConfig?.()) ?? o.config, app, summons);
  // Word for word: an address listed another way since is another consent.
  const listed = async (one: StagingSetting): Promise<boolean> =>
    (await now()).some((other) => Bun.deepEquals(other, one));
  // The clock too: whatever holds this machine up holds a timer up as well.
  const over = (): boolean => signal.aborted || left() <= 0;
  const read = async (settings: StagingSetting[]): Promise<boolean[]> => {
    try {
      return await soon(Promise.all(settings.map(listed)), left(), [false], signal);
    } catch (error) {
      // No word of the owner's is no yes.
      say(`the settings on this machine can't be read: ${messageOf(error)}`);
      return [false];
    }
  };

  /** One kind of proof, from the owner's setting to the app; why there is none, if there is none. */
  const one = async (
    what: string,
    /** Whether there is anything to look at in what its owner listed. */
    may: (all: readonly StagingSetting[]) => boolean,
    make: (o: WhereOptions, still: () => Promise<boolean>) => Promise<Ready>,
  ): Promise<string | undefined> => {
    let settings: StagingSetting[] = [];
    // Which of them it was about isn't in a proof, so all of them have to be there still.
    const still = async (): Promise<boolean> =>
      !over() && (await read(settings)).every(Boolean) && !over();
    const looking = async (): Promise<Ready | null> => {
      settings = await now();
      if (!may(settings)) return null;
      const where = {
        settings,
        listed,
        ...(staging === undefined ? {} : { named: staging }),
        ...{ base, commit, left, say, signal },
      };
      return await make(where, still);
    };
    const work = looking().catch((error: unknown): Ready => {
      say(`looking at staging stopped: ${messageOf(error)}`);
      return { none: HIT };
    });
    // Whatever it began ends by the same signal: a Chrome isn't left behind, nor its folder.
    const ready =
      (await soon(work, left(), undefined, signal)) ?? (await soon(work, TIDY_MS, late));
    if (ready === null) return undefined;
    const { there } = ready;
    // Whoever stopped the run knows, but not that something had gone out by then.
    if (o.signal?.aborted && !there) return undefined;
    const no = (none: string): string => {
      say(`${what}: ${none}${there ? `; ${there}, without a proof` : ""}`);
      return none;
    };
    if ("none" in ready) return no(ready.none);
    if (!(await still())) return no(TAKEN_BACK);
    await deliver(ready.proof, ready.saw, summons, app, o, { left, signal, may: still, there });
    return undefined;
  };

  if (request) {
    await one(
      "nothing from staging",
      (all) => all.length > 0,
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
    const accounts = accountsFor(o.paths.home, { domain: app.domain, repo: summons.repo ?? "" });
    const none = await one(
      "no picture from staging",
      // Those without pictures are asked too: one of them can be where the fix is.
      (all) => all.some((setting) => setting.pictures),
      async (where, still) => {
        const { path, signedIn } = picture;
        const made = await work.picture({ ...where, path, signedIn, accounts });
        if ("none" in made) {
          page.unlooked = made.unlooked;
          return made;
        }
        // Seen, whatever becomes of it on its way to the app.
        page.why = null;
        if (!(await still())) return { none: TAKEN_BACK };
        const at = await sent(made.seen, path, o, { left, signal, still });
        if ("none" in at) return at;
        const { proof, there } = at;
        const sides = proof.before ? "without the fix and with it" : "with the fix";
        return { proof, saw: `staging, a picture of ${proof.name} ${sides}`, there };
      },
    );
    // Which address it was is for the log: a proof doesn't say it either.
    page.why &&= (none ?? TAKEN_BACK).replace(/^https:\/\/\S+: /, "");
  }
}
