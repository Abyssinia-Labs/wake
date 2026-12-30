// Wake's own proof of a check's yes, from the answer to the app. It goes out
// over the place key, for the very summons this run claimed: the ticket, the
// repository and both commits are the app's own, and nothing the agent said
// is in it but which test. It is kept on this machine too, and only there
// when the app has no `wake:prove`.
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { proofsLine } from "../commands/proofs";
import { plainGit } from "../commit";
import { type PairedApp, writeJson } from "../config";
import type { Summons } from "../contract";
import type { Proof, Taken } from "../contract-prove";
import type { Exec } from "../exec";
import { EXACT_GIT } from "../launchers";
import { soon } from "../proc-end";
import type { RunOptions } from "../run";
import type { RunPlace } from "../run-place";
import { oneAtATime } from "../turns";
import { type NamedTest, titleOf } from "./named-test";
import { type ProveOptions, proveTest, shows } from "./prove";

const DELIVER_MS = 30_000;
const AGAIN_MS = 5_000;
const KEPT = 50;

type Kept = { summons: string; app: string; ref: string; at: number; taken: boolean; proof: Proof };

/** Adds it to this machine's own list, `proofs.json` in Wake's folder. */
async function keep(file: string, one: Kept): Promise<void> {
  await oneAtATime(file, async () => {
    const before: unknown = await readFile(file, "utf8").then(JSON.parse, () => []);
    await writeJson(file, [...(Array.isArray(before) ? before : []), one].slice(-KEPT));
  });
}

async function deliver(send: () => Promise<Taken | null>, over: () => boolean) {
  const taken = await soon(send(), DELIVER_MS, null);
  if (taken || over()) return taken;
  // The same one sent again changes nothing (the spec), so one lost answer costs no proof.
  await Bun.sleep(AGAIN_MS);
  return over() ? null : await soon(send(), DELIVER_MS, null);
}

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
  const { repo = "", commit = "", base = "" } = summons;
  const { clone, desk, defaultBranch } = place;
  // As its owner has it now: they may have taken it back since the check began.
  const config = (await o.readConfig?.()) ?? o.config;
  const settings = (config.proofs[app.domain] ?? []).filter(
    (one) => one.repo === repo.toLowerCase(),
  );
  const say = (line: string): void => o.onEvent?.(line);
  if (!desk || !defaultBranch || !o.left) return undefined;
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
  const folders: string[] = [];
  const proved = await work({
    exec: asIs(o.deps.exec),
    last: asIs(last),
    clone,
    root: dirname(desk),
    repo,
    domain: app.domain,
    defaultBranch,
    newId: o.deps.newId,
    records: { desks: o.paths.desks, made: o.paths.made, fences: o.paths.fences },
    onFolder: (folder) => {
      folders.push(folder);
      o.onFolders?.([...folders]);
    },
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
  const { prove } = o;
  const taken = prove ? await deliver(() => prove(proof), over) : null;
  say(
    `${titleOf(test)}: ${proof.before.result} without the fix, ${proof.after.result} with it, ${taken?.taken ? "sent to the app" : `kept on this machine only (${taken ? taken.why : "the app takes none, or couldn't be reached"})`}`,
  );
  await keep(join(o.paths.home, "proofs.json"), {
    summons: summons.id,
    app: app.domain,
    ref: summons.target.ref,
    at: Date.now(),
    taken: taken?.taken === true,
    proof,
  }).catch(() => undefined);
  if (!shows(proof)) return against(proof);
  if (taken?.taken) return undefined;
  return taken
    ? `the app didn't take Wake's (${taken.why}), which stays on its machine`
    : "the app takes none, or couldn't be reached, so Wake's stays on its machine";
}
