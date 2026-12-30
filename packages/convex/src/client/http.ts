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
   * The caller's address, for the per-address limits. Off by default, so
   * every caller is counted together: a header a caller can write would let
   * it dodge its own limits or spend someone else's. Pass
   * `trustHeader("x-forwarded-for")` only where you know your deployment's
   * proxy writes that header on every request.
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

/** A body of at most `most` bytes, or null: a longer one is let go as soon as it shows. */
export async function bytesOf(req: Request, most: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(req.headers.get("content-length") ?? 0) > most) return null;
  const reader = req.body?.getReader();
  if (!reader) return null;
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > most) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const one of parts) {
    all.set(one, at);
    at += one.byteLength;
  }
  return all;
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

/**
 * The caller's address read from a header your own proxies write, counted
 * from the end: a caller can put anything at the start of a header, but
 * not after what your proxies add. Use it only for a header your nearest
 * proxy sets on every request, overwriting any the caller sent (the
 * safest: one entry), or appends to. Behind `hops` proxies that each
 * append, the caller's address is the `hops`-th entry from the end; the
 * default, 1, is the last. Too few entries is null: counted with nobody.
 */
export function trustHeader(
  name: string,
  o: { hops?: number } = {},
): (req: Request) => string | null {
  const hops = Math.max(1, Math.floor(o.hops ?? 1));
  return (req) => {
    const entries = req.headers.get(name)?.split(",") ?? [];
    const entry = entries[entries.length - hops]?.trim();
    return entry && entry.length <= 64 ? entry : null;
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

/** The limit and the hashed address a route passes with a try; nothing when limits are off. */
export async function guardOf(
  req: Request,
  route: LimitRoute,
  o: GuardOptions,
): Promise<{ limit?: Limit; ipHash?: string }> {
  if (o.limits === false) return {};
  const ip = o.clientIp?.(req);
  return {
    limit: { ...DEFAULT_LIMITS[route], ...o.limits?.[route] },
    ...(ip ? { ipHash: await hashSecret(addressKey(ip)) } : {}),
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
