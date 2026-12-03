// Rate limits on the routes anyone on the internet can reach: pair, watch
// and forget. Each try costs the host a request and a few writes, so tries
// are counted in fixed windows, in all and, where the host says which
// address to trust (`clientIp`), per address; wrong tries from one address
// lock it out for the hour. There is no lockout for everyone: one attacker
// could hold it shut for every real pairing. The global window is the cost
// backstop, and with eight letters of thirty and ten-minute codes it also
// keeps guessing hopeless. Addresses are kept only as SHA-256 hashes, an
// IPv6 address by its /64, which one subscriber holds whole.
import { WakeError } from "./errors";
import { hashSecret } from "./keys";
import type { WakeStore } from "./store";

export type LimitRoute = "pair" | "watch" | "forget";
/** Tries a minute per address and in all; wrong tries an hour per address. */
export type Limit = { perIp: number; global: number; failuresPerIp: number };
export type Limits = Record<LimitRoute, Limit>;
/** A host's own numbers, route by route, or `false` for none (tests, a private network). */
export type LimitsOption = false | Partial<Record<LimitRoute, Partial<Limit>>>;

export const DEFAULT_LIMITS: Limits = {
  pair: { perIp: 10, global: 600, failuresPerIp: 30 },
  watch: { perIp: 10, global: 600, failuresPerIp: 30 },
  forget: { perIp: 30, global: 1000, failuresPerIp: 60 },
};

const MINUTE = 60_000;
const HOUR = 3_600_000;
export const TOO_MANY = "Too many tries. Wait a minute and try again.";
export const LOCKED = "Too many wrong codes. Try again within the hour.";

export function limitsOf(o: LimitsOption | undefined): Limits | null {
  if (o === false) return null;
  return {
    pair: { ...DEFAULT_LIMITS.pair, ...o?.pair },
    watch: { ...DEFAULT_LIMITS.watch, ...o?.watch },
    forget: { ...DEFAULT_LIMITS.forget, ...o?.forget },
  };
}

/**
 * What an address is counted as: an IPv4 address as it is, an IPv6 one by
 * its first 64 bits, since one subscriber is given a whole /64 to roam.
 */
export function addressKey(ip: string): string {
  const bare = (
    ip
      .trim()
      .replace(/^\[|\]$/g, "")
      .split("%")[0] ?? ""
  ).toLowerCase();
  const mapped = bare.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped?.[1]) return mapped[1];
  if (!bare.includes(":")) return bare;
  const [head = "", tail = ""] = bare.split("::");
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  const groups = bare.includes("::")
    ? [...front, ...Array<string>(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back]
    : front;
  return `${groups
    .slice(0, 4)
    .map((group) => (Number.parseInt(group, 16) || 0).toString(16))
    .join(":")}::/64`;
}

/** A refusal that says when the window refusing it ends. */
function refused(windowStart: number, windowMs: number, now: number, message: string): never {
  const retryAfter = Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000));
  throw new WakeError("RATE_LIMITED", message, retryAfter);
}

/**
 * Runs one try at `route` inside its limits, or refuses it with
 * RATE_LIMITED. Each count is taken before it is judged, in one statement,
 * so tries in parallel can't all slip under a limit. A wrong try is
 * counted up front and given back when the try turns out right: a code
 * that was wrong (CODE_INVALID) or a key that opened nothing (`wrong`). A
 * revoked agent's code was real, so AGENT_UNAVAILABLE is not wrong.
 */
export async function limited<T>(
  c: { store: WakeStore; now: () => number; limits: Limits | null },
  route: LimitRoute,
  ip: string | null | undefined,
  attempt: () => Promise<T>,
  wrong: (result: T) => boolean = () => false,
): Promise<T> {
  if (!c.limits) return await attempt();
  const limit = c.limits[route];
  const now = c.now();
  const minute = Math.floor(now / MINUTE) * MINUTE;
  const hour = Math.floor(now / HOUR) * HOUR;
  const { store } = c;
  // Everyone's first, so a flood of forged addresses makes no row per address.
  if ((await store.limitHit(`${route}:all:m`, minute)) > limit.global) {
    refused(minute, MINUTE, now, TOO_MANY);
  }
  if (!ip) return await attempt();
  const who = await hashSecret(addressKey(ip));
  if ((await store.limitHit(`${route}:ip:${who}:m`, minute)) > limit.perIp) {
    refused(minute, MINUTE, now, TOO_MANY);
  }
  const wrongs = `${route}:fail:ip:${who}:h`;
  if ((await store.limitHit(wrongs, hour)) > limit.failuresPerIp) {
    refused(hour, HOUR, now, LOCKED);
  }
  let result: T;
  try {
    result = await attempt();
  } catch (error) {
    if (!(error instanceof WakeError && error.code === "CODE_INVALID")) {
      await store.limitHit(wrongs, hour, -1);
    }
    throw error;
  }
  if (!wrong(result)) await store.limitHit(wrongs, hour, -1);
  return result;
}
