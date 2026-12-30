// The service token an owner gives Wake for a staging behind Cloudflare
// Access, and the account it may sign in with there. Each is kept where the place keys are (secrets.ts), one for each
// address, sent to that address alone and never written anywhere else: not to
// the config, the log or a proof.
import { type KeyStore, keychain } from "../secrets";
import type { StagingSetting } from "./staging";

export type AccessToken = { id: string; secret: string };

/** A test account: its e-mail or name, and its password. */
export type Account = { name: string; password: string };

/** No domain has a space in it, so this can't be a place's key. */
const nameOf = (origin: string): string => `staging ${origin}`;
const accountAt = (origin: string): string => `staging-account ${origin}`;

/** As a header takes it. */
const isPart = (v: unknown): v is string => typeof v === "string" && /^[!-~]{8,300}$/.test(v);

export const isAccessToken = (v: { id: string; secret: string }): boolean =>
  isPart(v.id) && isPart(v.secret);

export async function accessOf(
  origin: string,
  store: KeyStore = keychain,
): Promise<AccessToken | null> {
  const [id, secret, ...more] = ((await store.get(nameOf(origin))) ?? "").split("\n");
  return isPart(id) && isPart(secret) && more.length === 0 ? { id, secret } : null;
}

export async function keepAccess(
  origin: string,
  { id, secret }: AccessToken,
  store: KeyStore = keychain,
): Promise<void> {
  await store.set(nameOf(origin), `${id}\n${secret}`);
}

/** Long enough to be looked for on a page, and on one line. */
export const isAccount = ({ name, password }: Account): boolean =>
  /^[^\s\p{C}]{3,254}$/u.test(name) && /^[^\p{C}]{6,300}$/u.test(password);

export async function accountOf(
  origin: string,
  store: KeyStore = keychain,
): Promise<Account | null> {
  const [name = "", password = "", ...more] = ((await store.get(accountAt(origin))) ?? "").split(
    "\n",
  );
  return isAccount({ name, password }) && more.length === 0 ? { name, password } : null;
}

export async function keepAccount(
  origin: string,
  { name, password }: Account,
  store: KeyStore = keychain,
): Promise<void> {
  await store.set(accountAt(origin), `${name}\n${password}`);
}

type Listed = { staging: Record<string, StagingSetting[]> };

/** What is kept for the addresses as they are listed. */
function keptFor(config: Listed): Set<string> {
  const all = Object.values(config.staging).flat();
  return new Set(
    all.flatMap((one) => [
      ...(one.access ? [nameOf(one.origin)] : []),
      ...(one.signIn ? [accountAt(one.origin)] : []),
    ]),
  );
}

/** Forgets the token and the account of each address that needed one before and is no longer listed so, whatever took it off. */
export async function forgetUnlisted(
  before: Listed,
  after: Listed,
  store: KeyStore = keychain,
): Promise<void> {
  const still = keptFor(after);
  for (const name of keptFor(before)) if (!still.has(name)) await store.delete(name);
}

/** The headers of a request to the address it belongs to. */
export const accessHeaders = (token: AccessToken): Record<string, string> => ({
  "CF-Access-Client-Id": token.id,
  "CF-Access-Client-Secret": token.secret,
});
