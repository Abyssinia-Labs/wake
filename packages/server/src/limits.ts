// Rate limits on the routes anyone on the internet can reach: pair, watch
// and forget. Each guess at a code costs the host a request and a few
// writes, and each live code is a chance to hit, so tries are counted in
// fixed windows: per address and in all each minute, and wrong ones per
// address and in all each hour, after which the route locks until the
// hour is out. The global windows are what bound guessing and cost even
// when the address can be forged; the per-address ones keep one caller
// from spending everyone's. Addresses are kept only as SHA-256 hashes.
import { WakeError } from "./errors";
import { hashSecret } from "./keys";
import type { WakeStore } from "./store";

export type LimitRoute = "pair" | "watch" | "forget";
/** Tries a minute per address and in all; wrong tries an hour per address and in all. */
export type Limit = { perIp: number; global: number; failuresPerIp: number; failures: number };
export type Limits = Record<LimitRoute, Limit>;
/** A host's own numbers, route by route, or `false` for none (tests, a private network). */
export type LimitsOption = false | Partial<Record<LimitRoute, Partial<Limit>>>;

export const DEFAULT_LIMITS: Limits = {
  pair: { perIp: 10, global: 60, failuresPerIp: 30, failures: 600 },
  watch: { perIp: 10, global: 60, failuresPerIp: 30, failures: 600 },
  forget: { perIp: 30, global: 300, failuresPerIp: 60, failures: 3000 },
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

/** A refusal that says when the window refusing it ends. */
function refused(windowStart: number, windowMs: number, now: number, message: string): never {
  const retryAfter = Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000));
  throw new WakeError("RATE_LIMITED", message, retryAfter);
}

/**
 * Runs one try at `route` inside its limits, or refuses it with
 * RATE_LIMITED before it touches anything. A try is wrong when `attempt`
 * throws CODE_INVALID or AGENT_UNAVAILABLE, or answers what `wrong` says
 * is wrong (forget's false).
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
  const who = ip ? await hashSecret(ip) : null;
  const all = { tries: `${route}:all:m`, wrong: `${route}:fail:all:h` };
  const one = who ? { tries: `${route}:ip:${who}:m`, wrong: `${route}:fail:ip:${who}:h` } : null;
  const { store } = c;
  if ((await store.limitCount(all.wrong, hour)) >= limit.failures) {
    refused(hour, HOUR, now, LOCKED);
  }
  if (one && (await store.limitCount(one.wrong, hour)) >= limit.failuresPerIp) {
    refused(hour, HOUR, now, LOCKED);
  }
  if ((await store.limitCount(all.tries, minute)) >= limit.global) {
    refused(minute, MINUTE, now, TOO_MANY);
  }
  if (one && (await store.limitCount(one.tries, minute)) >= limit.perIp) {
    refused(minute, MINUTE, now, TOO_MANY);
  }
  await store.limitHit(all.tries, minute);
  if (one) await store.limitHit(one.tries, minute);
  const count = async (): Promise<void> => {
    await store.limitHit(all.wrong, hour);
    if (one) await store.limitHit(one.wrong, hour);
  };
  let result: T;
  try {
    result = await attempt();
  } catch (error) {
    if (
      error instanceof WakeError &&
      (error.code === "CODE_INVALID" || error.code === "AGENT_UNAVAILABLE")
    ) {
      await count();
    }
    throw error;
  }
  if (wrong(result)) await count();
  return result;
}
