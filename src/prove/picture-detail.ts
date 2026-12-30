// What the app hears beside the pictures of a page (picture.ts), on one line
// that has to fit its contract (PROOF_DETAIL) however much there is to say.
import { HIGH, WIDE } from "./tab";

export type SeenOf = {
  signedIn: boolean;
  /** What the page was answered with: with the fix, and without it. */
  status: number | null;
  before?: { status: number | null; same: boolean };
  /** A staging still runs what broke, and there is no picture of it. */
  alone: boolean;
  /** Requests that weren't sent, being no GET or HEAD. */
  unsent: number;
};

export function detailOf({ signedIn, status, before, alone, unsent }: SeenOf): string {
  const was = before ? `, without the fix ${before.status ?? "nothing"}` : "";
  return [
    `${WIDE} by ${HIGH}, signed in as ${signedIn ? "a test account" : "nobody"}`,
    `answered ${status ?? "nothing"}${was}`,
    ...(before?.same ? ["both identical"] : []),
    ...(alone ? ["nothing to compare it with"] : []),
    ...(unsent > 0 ? [`requests refused: ${unsent}`] : []),
  ].join("; ");
}
