// Wake's own proof of a check's yes, from the answer to the app. It goes out
// over the place key, for the very summons this run claimed: the ticket, the
// repository and both commits are the app's own, and nothing the agent said
// is in it but which test. It is kept on this machine too, and only there
// when the app has no `wake:prove`.
import { dirname } from "node:path";
import { proofsLine } from "../commands/proofs";
import { plainGit } from "../commit";
import type { PairedApp } from "../config";
import type { Summons } from "../contract";
import type { Proof } from "../contract-prove";
import type { Exec } from "../exec";
import { EXACT_GIT } from "../launchers";
import { messageOf } from "../log";
import type { RunOptions } from "../run";
import type { RunPlace } from "../run-place";
import { deliver } from "./deliver";
import { type NamedTest, titleOf } from "./named-test";
import { type ProveOptions, proveTest, shows } from "./prove";

const against = (proof: Proof): string =>
  proof.after.result === "failed"
    ? "run by Wake, the test fails with the fix"
    : "run by Wake, the test passes without the fix too";

export type ProveWork = (o: ProveOptions) => ReturnType<typeof proveTest>;

/** Makes the proof and sends it; why there is none for the yes, for the answer, or nothing when there is. */
export async function proveAnswer(
  summons: Summons,
  app: PairedApp,
  test: NamedTest,
  place: RunPlace,
  o: RunOptions,
  work: ProveWork = proveTest,
): Promise<string | undefined> {
  try {
    return await proveNow(summons, app, test, place, o, work);
  } catch (error) {
    // The check has its answer by now, and this only adds to it.
    try {
      o.onEvent?.(`making a proof stopped: ${messageOf(error)}`);
    } catch {
      // A log that can't be written is no reason either.
    }
    return "Wake hit an error on its machine";
  }
}

async function proveNow(
  summons: Summons,
  app: PairedApp,
  test: NamedTest,
  place: RunPlace,
  o: RunOptions,
  work: ProveWork,
): Promise<string | undefined> {
  const { repo = "", commit = "", base = "" } = summons;
  const { clone, desk } = place;
  // As its owner has it now: they may have taken it back since the check began.
  const config = (await o.readConfig?.()) ?? o.config;
  const settings = (config.proofs[app.domain] ?? []).filter(
    (one) => one.repo === repo.toLowerCase(),
  );
  const say = (line: string): void => o.onEvent?.(line);
  if (!desk || !o.left) return undefined;
  if (settings.length === 0) {
    say(`this yes has no proof; to let Wake run its test: ${proofsLine(app.domain, repo)}`);
    return undefined;
  }
  const { left, signal } = o;
  const over = (): boolean => signal?.aborted === true || left() <= 0;
  const last = o.last ?? o.deps.exec;
  // Wake's git as in the rest of the check (run-place.ts); an install keeps its own.
  const plain = await plainGit(o.deps.exec, clone);
  const asIs =
    (run: Exec): Exec =>
    (cmd, how) =>
      run(cmd, {
        ...how,
        env: { ...(cmd[0] === "git" ? { ...plain, ...EXACT_GIT } : {}), ...how?.env },
      });
  const proved = await work({
    exec: asIs(o.deps.exec),
    last: asIs(last),
    clone,
    root: dirname(desk),
    repo,
    newId: o.deps.newId,
    desks: o.paths.desks,
    base,
    commit,
    test,
    settings,
    home: o.paths.home,
    left,
    ...(signal ? { signal } : {}),
    say,
  });
  if (over()) return "there was no time left for one";
  if ("none" in proved) {
    say(`no proof: ${proved.none}`);
    return proved.none;
  }
  const { proof } = proved;
  const saw = `${titleOf(test)}: ${proof.before.result} without the fix, ${proof.after.result} with it`;
  const taken = await deliver(proof, saw, summons, app, o, { left, signal });
  if (!shows(proof)) return against(proof);
  if (taken?.taken) return undefined;
  return taken
    ? `the app didn't take Wake's (${taken.why}), which stays on its machine`
    : "the app takes none, or couldn't be reached, so Wake's stays on its machine";
}
