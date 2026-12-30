// Small pieces the routes share: JSON answers, the spec's error bodies,
// the bearer key, a body read as `unknown` and narrowed before use.
import { WakeError } from "./errors";

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

export function refuse(status: number, error: string, message: string): Response {
  return json(status, { error, message });
}

export const unpaired = (): Response =>
  refuse(401, "unpaired", "This place key opens nothing: it was forgotten, or its agent revoked.");

export const invalidBody = (shape: string): Response =>
  refuse(400, "invalid_body", `Send ${shape}.`);

export const noContent = (): Response => new Response(null, { status: 204 });

/** A value of a body, read as an object or nothing. */
export function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function bearer(req: Request): string | null {
  const match = req.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i);
  return match?.[1] ?? null;
}

export async function bodyOf(req: Request): Promise<Record<string, unknown>> {
  try {
    return record(await req.json()) ?? {};
  } catch {
    return {};
  }
}

/** A body of at most `most` bytes, or null: a longer one is let go as soon as it shows. */
export async function bytesOf(req: Request, most: number): Promise<Uint8Array | null> {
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

/**
 * The caller's address read from a header your own proxies write, counted
 * from the end: a caller can put anything at the start of a header, but
 * not after what your proxies add. Use it only for a header your nearest
 * proxy sets on every request, overwriting any the caller sent (the
 * safest: one entry, as `cf-connecting-ip` on Cloudflare), or appends to.
 * Behind `hops` proxies that each append (a CDN, then a load balancer),
 * the caller's address is the `hops`-th entry from the end; the default,
 * 1, is the last. Too few entries is null: counted with nobody.
 *
 *   wakeHandler(wake, { clientIp: trustHeader("cf-connecting-ip") })
 *   wakeHandler(wake, { clientIp: trustHeader("x-forwarded-for", { hops: 2 }) })
 */
export function trustHeader(
  name: string,
  o: { hops?: number } = {},
): (req: Request) => string | null {
  const hops = Math.max(1, Math.floor(o.hops ?? 1));
  return (req) => {
    const entries = req.headers.get(name)?.split(",") ?? [];
    const ip = entries[entries.length - hops]?.trim();
    return ip ? ip.slice(0, 64) : null;
  };
}

/** A refusal the spec names becomes its answer; anything else is the host's to see. */
export function answerFor(error: unknown): Response {
  if (error instanceof WakeError && error.code === "RATE_LIMITED") {
    const res = refuse(429, "rate_limited", error.detail ?? "Too many tries.");
    res.headers.set("retry-after", String(error.retryAfter ?? 60));
    return res;
  }
  if (error instanceof WakeError && error.code === "AGENT_UNAVAILABLE") {
    return refuse(403, "agent_unavailable", "This agent can no longer pair. Ask in the app.");
  }
  if (error instanceof WakeError && error.code === "UNPAIRED") return unpaired();
  if (error instanceof WakeError && error.code === "INVALID_BODY") {
    return invalidBody("what the spec allows");
  }
  if (error instanceof WakeError && error.code === "NOT_IN_PLAN") {
    return refuse(402, "not-in-plan", "The agent's plan doesn't include devices.");
  }
  throw error;
}
