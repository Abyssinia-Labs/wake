// A picture's way to the app, before the proof that names it: to the base
// the place was paired with, over the place key, and never to an address
// the app hands out. The app answers with its own id for it.
import type { PairedApp } from "../config";
import { asPicture } from "../contract-prove";

const SEND_MS = 30_000;

/** The app's id for it, or null: an app that takes no pictures has no such route. */
export async function sendPicture(
  app: Pick<PairedApp, "httpBase">,
  key: string,
  id: string,
  jpeg: Uint8Array,
  signal: AbortSignal,
  send: typeof fetch = fetch,
): Promise<string | null> {
  try {
    const base = app.httpBase.replace(/\/+$/, "");
    const res = await send(`${base}/wake/v1/prove/picture?id=${encodeURIComponent(id)}`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "image/jpeg" },
      body: Buffer.from(jpeg),
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(SEND_MS)]),
    });
    const said = res.ok ? asPicture(await res.json()) : null;
    return said && "picture" in said ? said.picture : null;
  } catch {
    return null;
  }
}
