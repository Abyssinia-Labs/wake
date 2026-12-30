// The test accounts an owner gives Wake to sign in with on a staging
// (`wakectl staging sign-in`), one for each app, repository and address: two
// that share a staging never share an account. Kept where the place keys are
// (secrets.ts) and never written anywhere else: not to the config, the log or
// a proof. One that was sent and didn't get in isn't tried again for an hour, so
// that checks don't lock it, unless its owner gives it anew.
import { join } from "node:path";
import { changeCounts, readCounts } from "../counts";
import { type KeyStore, keychain } from "../secrets";

/** Its e-mail or name, and its password. */
export type Account = { name: string; password: string };
export type Whose = { domain: string; repo: string; origin: string };

/**
 * No domain has a space in it, so this can't be a place's key; nor has any of
 * the three, so no two are one. A summons may write its repository in capitals.
 */
export const accountKey = ({ domain, repo, origin }: Whose): string =>
  `staging-account ${domain} ${repo.toLowerCase()} ${origin}`;

/** Long enough to be looked for on a page, and on one line. */
export const isAccount = ({ name, password }: Account): boolean =>
  /^[^\s\p{C}]{3,254}$/u.test(name) && /^[^\p{C}]{6,300}$/u.test(password);

export async function accountOf(whose: Whose, store: KeyStore = keychain): Promise<Account | null> {
  const kept = (await store.get(accountKey(whose))) ?? "";
  const [name = "", password = "", ...more] = kept.split("\n");
  return isAccount({ name, password }) && more.length === 0 ? { name, password } : null;
}

export async function keepAccount(
  whose: Whose,
  { name, password }: Account,
  store: KeyStore = keychain,
): Promise<void> {
  await store.set(accountKey(whose), `${name}\n${password}`);
}

export const forgetAccount = async (whose: Whose, store: KeyStore = keychain): Promise<void> =>
  await store.delete(accountKey(whose));

const REFUSED_MS = 60 * 60_000;
const refusals = (home: string): string => join(home, "refused-sign-ins.json");

/** Whether it was refused in the last hour. Throws when that can't be read: then nobody knows. */
export function wasRefused(home: string, whose: Whose, now = Date.now()): boolean {
  // One from the future is a clock that was set back, and no reason to wait for it.
  const recent = (at: number): boolean => at <= now && now - at < REFUSED_MS;
  return (readCounts(refusals(home))[accountKey(whose)] ?? []).some(recent);
}

export function noteRefused(home: string, whose: Whose, now = Date.now()): void {
  changeCounts(refusals(home), (all) => ({
    ...Object.fromEntries(
      Object.entries(all).filter(([, times]) => times.some((at) => now - at < REFUSED_MS)),
    ),
    [accountKey(whose)]: [now],
  }));
}

/** It got in after all, or its owner gave it anew and saw it work. */
export function forgetRefused(home: string, whose: Whose): void {
  changeCounts(refusals(home), (all) => {
    const { [accountKey(whose)]: refused, ...others } = all;
    return refused ? others : null;
  });
}

/** What a look may do with the accounts of one app and repository. */
export type Accounts = {
  get: (origin: string) => Promise<Account | null>;
  refused: (origin: string) => boolean;
  /**
   * Written before it is sent, and taken back once a page showed that it got
   * in: a try cut short was one too. Two checks at once could both read
   * `refused` before either writes this. That can't be, as only one incident
   * runs at a time (scheduler.ts); whoever lifts that limit has to make the
   * two one step.
   */
  refuse: (origin: string) => void;
  forgive: (origin: string) => void;
};
export function accountsFor(home: string, whose: Omit<Whose, "origin">): Accounts {
  return {
    get: async (origin) => await accountOf({ ...whose, origin }),
    refused: (origin) => wasRefused(home, { ...whose, origin }),
    refuse: (origin) => noteRefused(home, { ...whose, origin }),
    forgive: (origin) => forgetRefused(home, { ...whose, origin }),
  };
}
