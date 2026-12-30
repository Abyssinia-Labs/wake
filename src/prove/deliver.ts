// A proof's way to the app, whichever kind it is: over the place key, for
// the very summons this run claimed, and onto this machine's own list.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type PairedApp, writeJson } from "../config";
import type { Summons } from "../contract";
import type { AnyProof, Taken } from "../contract-prove";
import { soon } from "../proc-end";
import type { RunOptions } from "../run";
import { oneAtATime } from "../turns";

const DELIVER_MS = 30_000;
const AGAIN_MS = 5_000;
const KEPT = 50;

type Kept = {
  summons: string;
  app: string;
  ref: string;
  at: number;
  taken: boolean;
  proof: AnyProof;
};

/** Adds it to this machine's own list, `proofs.json` in Wake's folder. */
async function keep(file: string, one: Kept): Promise<void> {
  await oneAtATime(file, async () => {
    const before: unknown = await readFile(file, "utf8").then(JSON.parse, () => []);
    await writeJson(file, [...(Array.isArray(before) ? before : []), one].slice(-KEPT));
  });
}

async function send(
  proof: AnyProof,
  prove: NonNullable<RunOptions["prove"]>,
  over: () => boolean,
  may: () => Promise<boolean>,
): Promise<Taken | null> {
  if (!(await may())) return null;
  const taken = await soon(prove(proof), DELIVER_MS, null);
  if (taken || over()) return taken;
  // The same one sent again changes nothing (the spec), so one lost answer costs no proof.
  await Bun.sleep(AGAIN_MS);
  return over() || !(await may()) ? null : await soon(prove(proof), DELIVER_MS, null);
}

/** Sends it, keeps it here, and says in the log what `saw` and where it went; the app's answer, or null for none. */
export async function deliver(
  proof: AnyProof,
  saw: string,
  summons: Summons,
  app: PairedApp,
  o: RunOptions,
  how: {
    over: () => boolean;
    /** Whether its owner still allows it, asked before each time it goes out. */
    may?: () => Promise<boolean>;
    /** What of it the app has already, whatever becomes of the proof. */
    there?: string | undefined;
  },
): Promise<Taken | null> {
  const { over, may = async () => true, there } = how;
  const taken = o.prove ? await send(proof, o.prove, over, may) : null;
  const went = taken?.taken
    ? "sent to the app"
    : `${there ? `${there}, but the proof is ` : ""}kept on this machine only (${taken ? taken.why : "the app takes none, or couldn't be reached"})`;
  o.onEvent?.(`${saw}, ${went}`);
  await keep(join(o.paths.home, "proofs.json"), {
    summons: summons.id,
    app: app.domain,
    ref: summons.target.ref,
    at: Date.now(),
    taken: taken?.taken === true,
    proof,
  }).catch(() => undefined);
  return taken;
}
