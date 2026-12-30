// What only an incident's run does (WAK-31, WAK-32), around the run every
// summons gets (run.ts): one deadline from the claim to the last command,
// its owner's consent asked again at the very end, a check's answer read,
// and what a fix leaves for its second attempt.
import { attemptsMade, giveAttemptBack } from "./attempts";
import { removeCheck, stillAt } from "./check-worktree";
import type { ClaudeResult, ClaudeRun } from "./claude";
import type { Config, PairedApp } from "./config";
import type { Outcome, Summons } from "./contract";
import { Shareable } from "./errors";
import type { Exec } from "./exec";
import { rememberTip } from "./fix-worktree";
import {
  attemptKey,
  incidentOf,
  incidentRefusal,
  incidentRole,
  MOST_ATTEMPTS,
  minutesFor,
  outOfAttempts,
} from "./incidents";
import { EXACT_GIT } from "./launchers";
import { messageOf } from "./log";
import { forgetWorktree } from "./made";
import { soon } from "./proc-end";
import { NO_LIST, processes } from "./processes";
import { sweepProfiles } from "./prove/chrome-profile";
import { proveAnswer } from "./prove/for-check";
import { ANSWER_MS, lookAnswer, pagesFor, stagingOf } from "./prove/look-for-check";
import type { RunOptions } from "./run";
import type { RunPlace } from "./run-place";
import { STOPPED } from "./stop";
import {
  answerLine,
  answerReason,
  NO_ANSWER,
  readAnswer,
  UNREAD_PAGE,
  unseenReason,
} from "./verdict";

/** What ending the agent and removing a check's folder may take on top. */
const CLEAN_UP_MS = 60_000;

const SWEEP_MS = 5_000;
/** Removes the browser folders of Wakes that are gone; that they stay is no reason to do nothing else. */
export async function sweepLeft(say: (line: string) => void): Promise<void> {
  try {
    const gone = await soon(sweepProfiles(), SWEEP_MS, 0);
    if (gone > 0)
      say(`removed ${gone} browser folder${gone === 1 ? "" : "s"} an earlier Wake left`);
  } catch (error) {
    say(`what an earlier Wake left of its browser stays for now: ${messageOf(error)}`);
  }
}

/** An incident's commands: git as it is, and none that outlives the run's time. */
export function inTime(run: Exec, left: () => number, late: string): Exec {
  return async (cmd, options) => {
    const ms = left();
    if (ms <= 0) throw new Shareable(late);
    return await run(cmd, {
      ...options,
      env: { ...options?.env, ...EXACT_GIT },
      timeoutMs: Math.min(options?.timeoutMs ?? ms, ms),
    });
  };
}

/**
 * An incident's run in one stretch of time, counted from here: the claim was
 * just won. Waiting for the branch, git, the install and the agent all come
 * out of it. What hangs all the same is left behind, and starts nothing any
 * more once the time is up. Any other summons goes on as it always did.
 */
export async function inOneStretch(
  summons: Summons,
  o: RunOptions,
  work: (o: RunOptions) => Promise<Outcome>,
): Promise<Outcome> {
  if (!incidentRole(summons)) return await work(o);
  // What a Wake left behind that was killed: a browser's folder has its sign-in in it.
  if (summons.kind === "incident-check") await sweepLeft((line) => o.onEvent?.(line));
  const minutes = minutesFor(o.config, summons);
  const end = Date.now() + minutes * 60_000;
  const left = (): number => end - Date.now();
  const failed = (reason: string): Outcome => ({ id: summons.id, outcome: "failed", reason });
  const late = `Stopped after ${Math.round(minutes)} minutes.`;
  const outcome = await soon(
    work({
      ...o,
      left,
      deps: { ...o.deps, exec: inTime(o.deps.exec, left, late) },
      last: o.deps.exec,
    }).catch((error): Outcome => {
      // A command ended at the limit throws: that is the time's doing too.
      if (left() <= 0) return failed(late);
      throw error;
    }),
    left() + CLEAN_UP_MS,
    failed(late),
  );
  // Its owner's stop is looked at last, with nothing awaited after it: a yes
  // for a run somebody stopped would still be read as one.
  if (o.signal?.aborted) return failed(STOPPED);
  return outcome.outcome === "failed" && left() <= 0 ? failed(late) : outcome;
}

/** Why an incident's run may not begin, before anything is made for it. */
export async function refusedAtOnce(
  summons: Summons,
  app: PairedApp,
  o: RunOptions,
): Promise<string | null> {
  const refusal = incidentRefusal(o.config, app, summons);
  if (refusal || !incidentRole(summons)) return refusal;
  if (attemptsMade(o.paths.attempts, attemptKey(app, summons)) >= MOST_ATTEMPTS) {
    return outOfAttempts(summons);
  }
  return (await processes()) ? null : NO_LIST;
}

/** Why a run may not start its agent after all: a stop, and for an incident the time, or consent taken back while it got ready. */
export async function refusedAtLast(
  summons: Summons,
  app: PairedApp,
  o: RunOptions,
): Promise<string | null> {
  if (!incidentRole(summons)) return o.signal?.aborted ? STOPPED : null;
  const config = (await o.readConfig?.()) ?? o.config;
  if (o.signal?.aborted) return STOPPED;
  if (o.left && o.left() <= 0) return "It took too long to get ready.";
  return incidentRefusal(config, app, summons);
}

/** What a check's `ClaudeRun` adds: what it is asked, and which tools it has for it. */
export function checkAsked(
  summons: Summons,
  app: PairedApp,
  config: Config,
  o: {
    folder: string;
    servers: { own: string[]; others: string[] } | undefined;
    schema: string;
  },
): NonNullable<ClaudeRun["check"]> {
  const pages = pagesFor(config, app, summons);
  return {
    commit: summons.commit ?? "",
    base: summons.base ?? "",
    folder: o.folder,
    ...(summons.staging ? { staging: summons.staging } : {}),
    ...(stagingOf(config, app, summons).length > 0 ? { looks: true } : {}),
    ...(pages.length > 0 ? { pictures: true } : {}),
    ...(pages.some((one) => one.signIn) ? { signsIn: true } : {}),
    tools: summons.tools ?? [],
    own: o.servers?.own ?? [],
    others: o.servers?.others ?? [],
    schema: o.schema,
  };
}

/** A check's outcome: done with a yes or a no for its commit, and failed with anything else. */
export async function outcomeOfCheck(
  summons: Summons,
  result: ClaudeResult,
  app: PairedApp,
  place: RunPlace,
  o: RunOptions,
): Promise<Outcome> {
  const { id, commit = "" } = summons;
  const { clone, cwd, desk } = place;
  const answer = readAnswer(result.said, commit);
  if (!answer || !(await stillAt(o.deps.exec, clone, cwd, commit))) {
    return { id, outcome: "failed", reason: NO_ANSWER };
  }
  o.onEvent?.(answerLine(answer));
  const { request } = answer;
  // Its own mistake, so this check counts. Where nothing is photographed, no page it names is looked at.
  const unread = answer.pass && answer.picture === "unread";
  if (unread && pagesFor(o.config, app, summons).length > 0) {
    return { id, outcome: "failed", reason: UNREAD_PAGE };
  }
  const picture = answer.picture === "unread" ? null : answer.picture;
  const folders = [cwd, ...(desk ? [desk] : [])];
  // A yes is the agent's word; what Wake saw itself goes to the app by a call of its own.
  const unproved =
    answer.pass && answer.test ? await proveAnswer(summons, app, answer.test, place, o) : undefined;
  const named = { request, picture };
  const unseen = answer.pass ? await lookAnswer(summons, app, named, o, o.deps.look) : undefined;
  // It said yes to a page nobody could look at: that is one that can't tell.
  if (unseen && "none" in unseen) {
    // No fault of the check's, so it isn't one of the commit's two. One that used up its time is.
    if (!o.signal?.aborted && (!o.left || o.left() > ANSWER_MS)) {
      giveAttemptBack(o.paths.attempts, attemptKey(app, summons));
    }
    return { id, outcome: "failed", reason: unseenReason(picture?.path ?? "", unseen.none) };
  }
  const unlooked = unread ? "not allowed" : unseen?.unlooked;
  return {
    id,
    outcome: "done",
    reason: answerReason(answer, commit, folders, { unproved, unlooked }),
  };
}

/** After an incident's run, however it ended: a check's folder goes, a fix's branch is noted. */
export async function cleanUp(
  summons: Summons,
  app: PairedApp,
  { clone, cwd }: RunPlace,
  o: RunOptions,
): Promise<void> {
  const role = incidentRole(summons);
  if (!role) return;
  // Time of its own: a run that used all of its is cleaned up after too.
  const end = Date.now() + CLEAN_UP_MS / 2;
  const run = inTime(o.last ?? o.deps.exec, () => end - Date.now(), "Cleaning up took too long.");
  try {
    if (role === "check") {
      await removeCheck(run, clone, cwd, o.paths.desks);
      await forgetWorktree(o.paths.made, cwd);
    } else {
      const { repo = "", commit = "", branch = "" } = summons;
      const fix = { incident: incidentOf(app, summons), repo, commit, branch };
      await rememberTip(run, clone, o.paths.fixes, fix);
    }
  } catch (error) {
    o.onEvent?.(
      role === "check"
        ? `the check's folder stays for now: ${messageOf(error)}`
        : `where the fix left its branch wasn't kept, so a second attempt needs a new one: ${messageOf(error)}`,
    );
  }
}
