// One request to a staging its owner listed: GET or HEAD, by Wake, with
// nothing in it that the agent or the app wrote but the path. Each redirect
// is looked at before it is followed, and one that leaves the address ends
// it there. What comes back is somebody's page: it is read up to a limit and
// is only ever data.
import { type AccessToken, accessHeaders } from "./access";
import type { StagingRequest } from "./staging";

const MOST_HOPS = 5;
const MOST_READ = 1024 * 1024;
const REQUEST_MS = 15_000;
/** Of a text, how much may be characters nobody writes. */
const MOST_CONTROLS = 0.1;

export type Ask = {
  origin: string;
  /** Wake's own way out (staging-proxy.ts). */
  proxy: string;
  /** Whether it may still go out: its owner allows it, and there is time. Asked before every connection. */
  may: () => Promise<boolean>;
  access?: AccessToken;
  signal?: AbortSignal;
  /** What is left of the look's time. */
  left: () => number;
  /** Past every cache on the way, for an answer that has to be of now. */
  fresh?: boolean;
  /** Who else may sign the address's certificate: a test's own. */
  ca?: string;
};

/** `text` is null when what came back is none, whatever it calls itself. */
export type Answered = {
  status: number;
  type: string;
  text: string | null;
  /** It says that it comes from a cache on the way. */
  cached: boolean;
};

/**
 * The beginning of a body, however long it says it is, or turns out to be
 * once unpacked. What the cut goes through is left out whole: half a secret
 * no longer looks like one (scrub.ts). Null for what isn't text.
 */
async function beginning(response: Response): Promise<string | null> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const parts: Uint8Array[] = [];
  let size = 0;
  while (size < MOST_READ) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.byteLength;
  }
  await reader.cancel().catch(() => undefined);
  const cut = size >= MOST_READ;
  let text: string;
  try {
    const all = Buffer.concat(parts).subarray(0, MOST_READ);
    // `stream` lets the character a cut goes through be, and no other broken one.
    text = new TextDecoder("utf-8", { fatal: true }).decode(all, { stream: cut });
  } catch {
    return null;
  }
  const controls = text.match(/[^\P{Cc}\t\n\r]/gu)?.length ?? 0;
  if (text.includes("\0") || controls > text.length * MOST_CONTROLS) return null;
  return cut ? text.replace(/\S*$/, "") : text;
}

/** Whether an answer says that a cache gave it: its age, or what the usual ones write beside it. */
function fromCache(headers: Headers): boolean {
  const age = headers.get("age");
  // An age nobody can read is no word for "now".
  if (age !== null && !/^\s*0+\s*$/.test(age)) return true;
  return ["cf-cache-status", "x-cache", "x-vercel-cache", "cache-status"].some((one) =>
    /\bhit\b/i.test(headers.get(one) ?? ""),
  );
}

/** What the address answers in the end, or why there is no answer. */
export async function ask(
  { method, path }: StagingRequest,
  o: Ask,
): Promise<Answered | { none: string }> {
  let url = new URL(path, o.origin);
  const late = AbortSignal.timeout(Math.max(1, Math.min(REQUEST_MS, o.left())));
  const signal = o.signal ? AbortSignal.any([late, o.signal]) : late;
  let cached = false;
  for (let hops = 0; hops <= MOST_HOPS; hops++) {
    // Asked at every hop: the token goes with the request, and only to its own address.
    if (url.origin !== o.origin) return { none: "it sends on to another address" };
    if (!(await o.may())) return { none: "it was stopped" };
    try {
      const response = await fetch(url.href, {
        method,
        redirect: "manual",
        signal,
        proxy: o.proxy,
        // Never a connection from before: each one's address is looked at.
        keepalive: false,
        headers: {
          Accept: "*/*",
          "User-Agent": "wake",
          ...(o.fresh ? { "Cache-Control": "no-cache" } : {}),
          ...(o.access ? accessHeaders(o.access) : {}),
        },
        tls: { rejectUnauthorized: true, ...(o.ca ? { ca: o.ca } : {}) },
      });
      cached ||= fromCache(response.headers);
      const to = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && to !== null) {
        await response.body?.cancel();
        const next = URL.parse(to, url.href);
        if (!next) return { none: "it sends on to no address" };
        url = next;
        continue;
      }
      const type = (response.headers.get("content-type") ?? "").toLowerCase();
      return { status: response.status, type, text: await beginning(response), cached };
    } catch {
      // The error's own words can hold the address of the proxy, password and all.
      return { none: late.aborted ? "it didn't answer in time" : "it couldn't be reached" };
    }
  }
  return { none: "it sends on and on" };
}
