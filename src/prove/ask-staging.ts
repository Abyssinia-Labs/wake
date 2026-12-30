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

export type Ask = {
  origin: string;
  /** Wake's own way out (staging-proxy.ts). */
  proxy: string;
  access?: AccessToken;
  signal?: AbortSignal;
  /** What is left of the check's time. */
  left: () => number;
  /** Who else may sign the address's certificate: a test's own. */
  ca?: string;
};

export type Answered = { status: number; type: string; text: string; hops: number };

/**
 * The beginning of a body, however long it says it is, or turns out to be
 * once unpacked. What the cut goes through is left out whole: half a secret
 * no longer looks like one (scrub.ts).
 */
async function beginning(response: Response): Promise<string> {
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
  const text = new TextDecoder().decode(Buffer.concat(parts).subarray(0, MOST_READ));
  return size < MOST_READ ? text : text.replace(/\S*$/, "");
}

/** What the address answers in the end, or why there is no answer. */
export async function ask(
  { method, path }: StagingRequest,
  o: Ask,
): Promise<Answered | { none: string }> {
  let url = new URL(path, o.origin);
  const late = AbortSignal.timeout(Math.max(1, Math.min(REQUEST_MS, o.left())));
  const signal = o.signal ? AbortSignal.any([late, o.signal]) : late;
  for (let hops = 0; hops <= MOST_HOPS; hops++) {
    // Asked at every hop: the token goes with the request, and only to its own address.
    if (url.origin !== o.origin) return { none: "it sends on to another address" };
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
          ...(o.access ? accessHeaders(o.access) : {}),
        },
        tls: { rejectUnauthorized: true, ...(o.ca ? { ca: o.ca } : {}) },
      });
      const to = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && to !== null) {
        await response.body?.cancel();
        const next = URL.parse(to, url.href);
        if (!next) return { none: "it sends on to no address" };
        url = next;
        continue;
      }
      const type = (response.headers.get("content-type") ?? "").toLowerCase();
      return { status: response.status, type, text: await beginning(response), hops };
    } catch {
      // The error's own words can hold the address of the proxy, password and all.
      return { none: late.aborted ? "it didn't answer in time" : "it couldn't be reached" };
    }
  }
  return { none: "it sends on and on" };
}
