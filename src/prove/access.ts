// The service token an owner gives Wake for a staging behind Cloudflare
// Access. It is kept where the place keys are (secrets.ts), one for each
// address, sent to that address alone and never written anywhere else: not to
// the config, the log or a proof.
import { type KeyStore, keychain } from "../secrets";
import type { StagingSetting } from "./staging";

export type AccessToken = { id: string; secret: string };

/** No domain has a space in it, so this can't be a place's key. */
const nameOf = (origin: string): string => `staging ${origin}`;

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

type Listed = { staging: Record<string, StagingSetting[]> };

function withAccess(config: Listed): Set<string> {
  const all = Object.values(config.staging).flat();
  return new Set(all.filter((one) => one.access).map((one) => one.origin));
}

/** Forgets the token of each address that needed one before and is no longer listed so, whatever took it off. */
export async function forgetUnlisted(
  before: Listed,
  after: Listed,
  store: KeyStore = keychain,
): Promise<void> {
  const still = withAccess(after);
  for (const origin of withAccess(before)) {
    if (!still.has(origin)) await store.delete(nameOf(origin));
  }
}

/** The headers of a request to the address it belongs to. */
export const accessHeaders = (token: AccessToken): Record<string, string> => ({
  "CF-Access-Client-Id": token.id,
  "CF-Access-Client-Secret": token.secret,
});
