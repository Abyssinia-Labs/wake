// What a check's machine sends of a fix while it runs (the spec's "What Wake
// proves"): its proofs, one of each kind, and the pictures one of them
// names. The package checks the place, the running check and the shape; the
// host keeps them, and takes none of a kind it has no hook for.
import {
  isPicture,
  notRunning,
  type PictureProof,
  type Proof,
  type ProofTaken,
  proofFor,
  type RequestProof,
} from "./proof";
import type { SummonsRow } from "./store";
import { placeOf, type WakeContext } from "./wire";

/** Whether the host has the proof now, the run ended before it could, or it has another one of that run. */
export type ProofKept = "kept" | "over" | "other_proof";
/**
 * The host's part of `wake:prove`: keep what a check's machine saw beside
 * the check, as text for people. The check can end while this runs, so
 * store the proof in one statement or transaction with the check of the
 * claim (`claimHeld`, from `/drizzle` or `/sqlite`), or a proof turns up on
 * a run its app has already judged. A run has one proof: answer "kept" for
 * the same one again (`sameProof`), and "other_proof" for another. One that
 * throws takes nothing, and Wake tries again.
 */
export type ProofHook = (check: SummonsRow, proof: Proof) => ProofKept | Promise<ProofKept>;
/** The same for what a check's machine got from staging: a run has one of each kind. */
export type RequestProofHook = (
  check: SummonsRow,
  proof: RequestProof,
) => ProofKept | Promise<ProofKept>;
/** The same for the page it photographed there. Take only ids `onPicture` gave for this very check. */
export type PictureProofHook = (
  check: SummonsRow,
  proof: PictureProof,
) => ProofKept | Promise<ProofKept>;
/**
 * Keeps one picture, a JPEG of at most a megabyte, and answers your own id
 * for it (1 to 128 printable characters), or null to refuse it. The proof
 * that names it comes a moment later, or never: keep which check it was for,
 * and now and then remove those no proof names, a while after their check has
 * ended.
 */
export type PictureHook = (
  check: SummonsRow,
  jpeg: Uint8Array,
) => string | null | Promise<string | null>;

export type ProvingHooks = {
  /** Takes the proof of a check (the spec's `prove`), to keep it; without it, none is taken. */
  onProof?: ProofHook;
  /** Takes what a check's machine got from staging, to keep it; without it, none is taken. */
  onRequestProof?: RequestProofHook;
  /** Takes a picture of staging, and the proof that names it: both, or none is taken. */
  onPicture?: PictureHook;
  onPictureProof?: PictureProofHook;
};

/** Those of `o` that are there. */
export function provingHooks(o: ProvingHooks): ProvingHooks {
  const { onProof, onRequestProof, onPicture, onPictureProof } = o;
  return {
    ...(onProof ? { onProof } : {}),
    ...(onRequestProof ? { onRequestProof } : {}),
    ...(onPicture && onPictureProof ? { onPicture, onPictureProof } : {}),
  };
}

/** What this place's machine saw of the fix a check it is running now is about; null where the host takes none. */
export async function prove(
  c: WakeContext,
  key: string,
  id: string,
  sent: unknown,
): Promise<ProofTaken | null> {
  if (!c.onProof && !c.onRequestProof && !c.onPictureProof) return null;
  const place = await placeOf(c, key);
  const row = await c.store.summonsById(id);
  const read = proofFor(row, place.id, sent);
  if (!row || "why" in read) return { taken: false, why: "why" in read ? read.why : "not_yours" };
  const { proof } = read;
  const keeping =
    proof.what === "request"
      ? c.onRequestProof?.(row, proof)
      : proof.what === "picture"
        ? c.onPictureProof?.(row, proof)
        : c.onProof?.(row, proof);
  // A kind this host doesn't take is one it doesn't know.
  if (keeping === undefined) return { taken: false, why: "shape" };
  const kept = await keeping;
  return kept === "kept" ? { taken: true } : { taken: false, why: kept };
}

export type PictureTaken = { picture: string } | Extract<ProofTaken, { taken: false }>;

/** A picture for such a proof; null where the host takes none. `read` is called for a running check alone. */
export async function picture(
  c: WakeContext,
  key: string,
  id: string,
  read: () => Promise<Uint8Array | null>,
): Promise<PictureTaken | null> {
  if (!c.onPicture) return null;
  const place = await placeOf(c, key);
  const before = notRunning(await c.store.summonsById(id), place.id);
  if (before) return { taken: false, why: before };
  const jpeg = await read();
  if (!jpeg || !isPicture(jpeg)) return { taken: false, why: "shape" };
  // A megabyte takes its time, and the check can have ended while it came.
  const row = await c.store.summonsById(id);
  const not = notRunning(row, place.id);
  if (not || !row) return { taken: false, why: not ?? "not_yours" };
  const kept = await c.onPicture(row, jpeg);
  return kept === null ? { taken: false, why: "other_proof" } : { picture: kept };
}
