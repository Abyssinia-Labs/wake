// What the tests of a lockfile's readers share: each case changes one thing of
// an update that passes, and names the verdict it gets then.
import { expect, test } from "bun:test";
import type { Verdict } from "./merge/files/versions";

export const hash = (letter: string): string => `sha512-${letter.repeat(86)}==`;
export type Fields = Record<string, unknown>;
export type Case<Lock> = [what: string, change: (is: Lock, was: Lock) => void, verdict?: Verdict];

/** Each case on its own, and the verdict it should get. */
export function hold<Lock>(cases: Case<Lock>[], judge: (change: Case<Lock>[1]) => Verdict): void {
  test.each(cases)("%s", (_, change, verdict = "diff") => {
    expect(judge(change)).toBe(verdict);
  });
}
