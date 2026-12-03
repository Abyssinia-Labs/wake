// Small pieces the routes share: JSON answers, the spec's error bodies,
// CORS for the routes a browser calls, and the caller's address and the
// limits a route counts it against.

import { DEFAULT_LIMITS, type Limit, type LimitRoute } from "../component/guards.js";
import { hashSecret } from "../component/keys.js";

export type { Limit, LimitRoute };

/** A host's own numbers, route by route, or `false` for none (tests, a private network). */
export type LimitsOption = false | Partial<Record<LimitRoute, Partial<Limit>>>;

/** What the routes take beyond the app's name: how to limit tries, and whose address it is. */
export type GuardOptions = {
  /** Tries a minute and wrong tries an hour, per address and in all; defaults in `DEFAULT_LIMITS`. */
  limits?: LimitsOption;
  /**
   * The caller's address, for the per-address limits. By default the last
   * `X-Forwarded-For` entry, the one the nearest proxy added. Answer null
   * to count every caller together.
   */
  clientIp?: (req: Request) => string | null;
};

// The watch routes read no cookies, so a device in a browser may call them
// from anywhere (the spec's "The watch calls"); `forget` is one of them.
export const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-max-age": "86400",
};

export function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });
}

export function withCors(res: Response): Response {
  for (const [name, value] of Object.entries(CORS)) res.headers.set(name, value);
  return res;
}

export function refuse(status: number, error: string, message: string): Response {
  return json(status, { error, message });
}

export function text(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= max
    ? value.trim()
    : null;
}

export async function bodyOf(req: Request): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await req.json();
    return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  } catch {
    // Not JSON: refused by the caller like any other wrong body.
    return {};
  }
}

/** The last `X-Forwarded-For` entry: the nearest proxy's word, not the caller's. */
export function forwardedFor(req: Request): string | null {
  const last = req.headers.get("x-forwarded-for")?.split(",").pop()?.trim();
  return last && last.length <= 64 ? last : null;
}

/** The limit and the hashed address a route passes with a try; nothing when limits are off. */
export async function guardOf(
  req: Request,
  route: LimitRoute,
  o: GuardOptions,
): Promise<{ limit?: Limit; ipHash?: string }> {
  if (o.limits === false) return {};
  const ip = (o.clientIp ?? forwardedFor)(req);
  return {
    limit: { ...DEFAULT_LIMITS[route], ...o.limits?.[route] },
    ...(ip ? { ipHash: await hashSecret(ip) } : {}),
  };
}

/** The spec's 429: when to try again, and why. */
export function rateLimited(o: { retryAfter: number; locked: boolean }): Response {
  return json(
    429,
    {
      error: "rate_limited",
      message: o.locked
        ? "Too many wrong codes. Try again within the hour."
        : "Too many tries. Wait a minute and try again.",
    },
    { "retry-after": String(o.retryAfter) },
  );
}
