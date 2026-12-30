import { expect, test } from "bun:test";
import { sendPicture } from "./send-picture";

const app = { httpBase: "https://api.acme.dev/" };
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

test("a picture goes to the base the place was paired with, over its key", async () => {
  const seen: { url: string; init: RequestInit | undefined }[] = [];
  const send = (answer: () => Response): typeof fetch =>
    (async (url: string, init?: RequestInit) => {
      seen.push({ url, init });
      return answer();
    }) as unknown as typeof fetch;
  const said = await sendPicture(
    app,
    "key-1",
    "a/b",
    jpeg,
    new AbortController().signal,
    send(() => Response.json({ picture: "id-1" })),
  );
  expect(said).toBe("id-1");
  expect(seen[0]?.url).toBe("https://api.acme.dev/wake/v1/prove/picture?id=a%2Fb");
  expect(seen[0]?.init).toMatchObject({ method: "POST", redirect: "error" });
  expect(new Headers(seen[0]?.init?.headers).get("authorization")).toBe("Bearer key-1");
  // An app that doesn't serve it, refuses it, or answers with something that is no id.
  for (const answer of [
    () => new Response("", { status: 404 }),
    () => Response.json({ taken: false, why: "over" }),
    () => Response.json({ picture: "two words" }),
    () => Response.json({ picture: "x".repeat(129) }),
    () => new Response("<html>"),
    () => {
      throw new Error("offline");
    },
  ]) {
    expect(
      await sendPicture(app, "key-1", "a", jpeg, new AbortController().signal, send(answer)),
    ).toBeNull();
  }
});

test("a picture on its way ends with the signal it was sent with", async () => {
  const stop = new AbortController();
  const send = (async (_url: string, init?: RequestInit) => {
    stop.abort();
    init?.signal?.throwIfAborted();
    return Response.json({ picture: "id-1" });
  }) as unknown as typeof fetch;
  expect(await sendPicture(app, "key-1", "a", jpeg, stop.signal, send)).toBeNull();
});
