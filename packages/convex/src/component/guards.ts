// The numbers and shapes of the rate limits (limits.ts keeps the counts),
// apart so the host's routes import them without the component's
// functions.
import { type Infer, v } from "convex/values";

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

/** Tries a minute per address and in all; wrong tries an hour per address and in all. */
export const limit = v.object({
  perIp: v.number(),
  global: v.number(),
  failuresPerIp: v.number(),
  failures: v.number(),
});
export type Limit = Infer<typeof limit>;
export type LimitRoute = "pair" | "watch" | "forget";

/** What a route passes with each try: its numbers, and the caller's address hashed, if known. */
export const limitArgs = { limit: v.optional(limit), ipHash: v.optional(v.string()) };

export const DEFAULT_LIMITS: Record<LimitRoute, Limit> = {
  pair: { perIp: 10, global: 60, failuresPerIp: 30, failures: 600 },
  watch: { perIp: 10, global: 60, failuresPerIp: 30, failures: 600 },
  forget: { perIp: 30, global: 300, failuresPerIp: 60, failures: 3000 },
};

/** A try refused before it touched anything: when to try again, and whether wrong tries locked it. */
export const rateLimited = v.object({
  refused: v.literal("rate_limited"),
  retryAfter: v.number(),
  locked: v.boolean(),
});
export type RateLimited = Infer<typeof rateLimited>;
