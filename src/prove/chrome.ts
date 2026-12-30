// The Chrome installed on this machine, for one picture: without a window,
// in a profile that goes afterwards, spoken to over a pipe that no other
// program can reach. All it asks for goes through Wake's proxy
// (staging-proxy.ts); its own sandbox stays on.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { isRecord } from "../contract";

/** What it says, and the answers to what it was asked, by `send`. */
export type Said = { method: string; params: Record<string, unknown>; session?: string };

export type Chrome = {
  /** Its answer, or a `ChromeError` once `ms` have gone without one. */
  send: (
    method: string,
    params?: Record<string, unknown>,
    session?: string,
    ms?: number,
  ) => Promise<Record<string, unknown>>;
  on: (hear: (said: Said) => void) => void;
  /** Once it is gone, whoever ended it. */
  ended: Promise<void>;
  close: () => Promise<void>;
};

/** What stopped it, in Wake's own words alone: Chrome's can hold the page's. */
export class ChromeError extends Error {}
/** An answer that never came. */
export class NoAnswer extends ChromeError {}

/** None of its answers is waited for without an end, and none until the whole look's. */
const ANSWER_MS = 15_000;

const FLAGS = [
  "--headless=new",
  "--remote-debugging-pipe",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-default-apps",
  "--disable-extensions",
  "--disable-sync",
  "--disable-breakpad",
  "--disable-domain-reliability",
  "--metrics-recording-only",
  "--mute-audio",
  "--hide-scrollbars",
  "--password-store=basic",
  "--use-mock-keychain",
  "--force-color-profile=srgb",
  "--window-size=1280,800",
  // Ways out that don't ask the proxy: names looked up here, QUIC, and WebRTC's own UDP.
  "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
  "--dns-prefetch-disable",
  "--disable-quic",
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  // What it sends by itself, past the hand Wake has on a page's requests (page.ts): a POST
  // to wherever the page wants to hear of errors.
  "--disable-features=Reporting,NetworkErrorLogging",
  "--block-new-web-contents",
];
/** And what it fetches ahead for a page nobody opened: never (2). */
const PREFERENCES = { net: { network_prediction_options: 2 } };

/** Where it is on this machine, or null. Its owner's own, never one Wake fetched. */
export async function findChrome(): Promise<string | null> {
  if (process.platform !== "darwin") {
    const names = ["google-chrome-stable", "google-chrome", "chromium", "chromium-browser"];
    return names.map((one) => Bun.which(one)).find((one) => one !== null) ?? null;
  }
  const names = ["Google Chrome", "Chromium"];
  const all = names.map((one) => `/Applications/${one}.app/Contents/MacOS/${one}`);
  for (const one of all.flatMap((path) => [path, `${homedir()}${path}`])) {
    if (await Bun.file(one).exists()) return one;
  }
  return null;
}

/**
 * Its pipes are 3 and 4, which Bun hands on unreliably: 1 start in 12 went
 * silent. The shell puts stdin and stdout there, and becomes Chrome.
 */
const PIPED = 'exec "$@" 3<&0 4>&1 0</dev/null 1>/dev/null';

const GONE_MS = 3_000;

/** Ends it with every process it started: a helper left alone still writes into the profile. */
async function endAll(group: number): Promise<void> {
  const until = Date.now() + GONE_MS;
  try {
    process.kill(-group, "SIGKILL");
    // Throws once there is nobody left in it.
    for (; Date.now() < until; await Bun.sleep(20)) process.kill(-group, 0);
  } catch {
    // All gone.
  }
}

const remove = (folder: string): Promise<void> =>
  rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

/** A folder of its own to run in, which isn't left behind half made. */
async function newProfile(): Promise<string> {
  const profile = await mkdtemp(join(tmpdir(), "wake-chrome-"));
  try {
    await mkdir(join(profile, "Default"));
    await Bun.write(join(profile, "Default", "Preferences"), JSON.stringify(PREFERENCES));
    return profile;
  } catch (error) {
    await remove(profile).catch(() => undefined);
    throw error;
  }
}

export async function startChrome(
  program: string,
  o: {
    proxy: string;
    flags?: readonly string[];
    /** Ends it at once, with all it started. */
    signal?: AbortSignal;
    /** How long each answer may take, where a call doesn't say. */
    answerMs?: number;
  },
): Promise<Chrome> {
  const { host } = new URL(o.proxy);
  const profile = await newProfile();
  const proc = Bun.spawn(
    [
      ...["/bin/sh", "-c", PIPED, "sh", program, ...FLAGS],
      `--user-data-dir=${profile}`,
      `--proxy-server=http://${host}`,
      // Without it Chrome goes to this machine's own addresses past the proxy.
      "--proxy-bypass-list=<-loopback>",
      ...(o.flags ?? []),
      "about:blank",
    ],
    {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
      detached: true,
      env: { PATH: "/usr/bin:/bin", HOME: profile },
    },
  );
  let ending: Promise<void> | undefined;
  const end = (): Promise<void> => {
    ending ??= endAll(proc.pid);
    return ending;
  };
  const stop = (): void => void end();
  o.signal?.addEventListener("abort", stop, { once: true });
  if (o.signal?.aborted) stop();
  type Answer = { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void };
  const waiting = new Map<number, Answer>();
  const hearing: ((said: Said) => void)[] = [];
  let last = 0;
  let gone = false;

  const take = (text: string): void => {
    const said: unknown = JSON.parse(text);
    if (!isRecord(said)) return;
    if (typeof said.id === "number") {
      const one = waiting.get(said.id);
      waiting.delete(said.id);
      if (isRecord(said.error)) one?.reject(new Error(`Chrome: ${String(said.error.message)}`));
      else one?.resolve(isRecord(said.result) ? said.result : {});
    } else if (typeof said.method === "string") {
      const { method, params, sessionId } = said;
      const one: Said = {
        method,
        params: isRecord(params) ? params : {},
        ...(typeof sessionId === "string" ? { session: sessionId } : {}),
      };
      for (const hear of hearing) hear(one);
    }
  };
  const reading = (async () => {
    let had: Buffer[] = [];
    for await (const chunk of proc.stdout) {
      let rest = Buffer.from(chunk);
      for (let end = rest.indexOf(0); end >= 0; end = rest.indexOf(0)) {
        take(Buffer.concat([...had, rest.subarray(0, end)]).toString("utf8"));
        had = [];
        rest = rest.subarray(end + 1);
      }
      if (rest.length > 0) had.push(rest);
    }
  })()
    .catch(() => undefined)
    .finally(() => {
      gone = true;
      for (const one of waiting.values()) one.reject(new ChromeError("Chrome ended"));
      waiting.clear();
    });

  const chrome: Chrome = {
    send: (method, params = {}, session, ms = o.answerMs ?? ANSWER_MS) => {
      if (gone) return Promise.reject(new ChromeError("Chrome ended"));
      last += 1;
      const id = last;
      const one = Promise.withResolvers<Record<string, unknown>>();
      const timer = setTimeout(() => {
        waiting.delete(id);
        const after = `within ${ms / 1000} seconds`;
        one.reject(new NoAnswer(`Chrome didn't answer ${method} ${after}`));
      }, ms);
      waiting.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          one.resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          one.reject(e);
        },
      });
      proc.stdin.write(
        `${JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) })}\0`,
      );
      proc.stdin.flush();
      return one.promise;
    },
    on: (hear) => void hearing.push(hear),
    ended: reading,
    close: async () => {
      o.signal?.removeEventListener("abort", stop);
      await end();
      await proc.exited;
      await reading;
      await remove(profile);
    },
  };
  try {
    // Its first word: a start that went silent is told from a page that did.
    await chrome.send("Browser.getVersion");
  } catch (error) {
    const why = o.signal?.aborted ? "was stopped" : gone ? "ended" : "never said a word";
    await chrome.close().catch(() => undefined);
    throw new ChromeError(`Chrome was started and ${why}`, { cause: error });
  }
  return chrome;
}
