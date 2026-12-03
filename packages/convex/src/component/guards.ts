// The numbers and shapes of the rate limits (limits.ts keeps the counts),
// apart so the host's routes import them without the component's
// functions.
import { type Infer, v } from "convex/values";

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

/**
 * Tries a minute from one address, and wrong tries an hour from one
 * address. Nothing counts every caller together: a limit for everyone is
 * one an attacker fills to shut pairing for all, so the backstop on cost
 * belongs at the edge (a rate limit in front of `/wake/v1/*`).
 */
export const limit = v.object({ perIp: v.number(), failuresPerIp: v.number() });
export type Limit = Infer<typeof limit>;
export type LimitRoute = "pair" | "watch" | "forget";

/** What a route passes with each try: its numbers, and the caller's address hashed, if known. */
export const limitArgs = { limit: v.optional(limit), ipHash: v.optional(v.string()) };

export const DEFAULT_LIMITS: Record<LimitRoute, Limit> = {
  pair: { perIp: 10, failuresPerIp: 30 },
  watch: { perIp: 10, failuresPerIp: 30 },
  forget: { perIp: 30, failuresPerIp: 60 },
};

/** A try refused before it touched anything: when to try again, and whether wrong tries locked it. */
export const rateLimited = v.object({
  refused: v.literal("rate_limited"),
  retryAfter: v.number(),
  locked: v.boolean(),
});
export type RateLimited = Infer<typeof rateLimited>;
