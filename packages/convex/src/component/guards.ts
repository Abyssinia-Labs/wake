// The numbers and shapes of the rate limits (limits.ts keeps the counts),
// apart so the host's routes import them without the component's
// functions.
import { type Infer, v } from "convex/values";

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

/**
 * Tries a minute per address and in all; wrong tries an hour per address.
 * No lockout for everyone: one attacker could hold it shut for every real
 * pairing.
 */
export const limit = v.object({
  perIp: v.number(),
  global: v.number(),
  failuresPerIp: v.number(),
});
export type Limit = Infer<typeof limit>;
export type LimitRoute = "pair" | "watch" | "forget";

/** What a route passes with each try: its numbers, and the caller's address hashed, if known. */
export const limitArgs = { limit: v.optional(limit), ipHash: v.optional(v.string()) };

/**
 * The global window is the cost backstop: 600 tries a minute at most. With
 * eight letters of thirty and codes that live ten minutes, that also keeps
 * guessing hopeless.
 */
export const DEFAULT_LIMITS: Record<LimitRoute, Limit> = {
  pair: { perIp: 10, global: 600, failuresPerIp: 30 },
  watch: { perIp: 10, global: 600, failuresPerIp: 30 },
  forget: { perIp: 30, global: 1000, failuresPerIp: 60 },
};

/** A try refused before it touched anything: when to try again, and whether wrong tries locked it. */
export const rateLimited = v.object({
  refused: v.literal("rate_limited"),
  retryAfter: v.number(),
  locked: v.boolean(),
});
export type RateLimited = Infer<typeof rateLimited>;
