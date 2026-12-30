// A staging for tests: one TLS server on this machine that answers for any
// host under staging.example, and a dial that leads there whatever address a
// name was given, so that Wake's own checks of the address stay in between.
import { createHash, X509Certificate } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Dial } from "./staging-proxy";

export type Seen = { host: string; method: string; path: string; headers: Headers };
export type Answers = (seen: Seen) => Response | Promise<Response>;

export const PUBLIC = "93.184.216.34";

export type FakeStaging = {
  ca: string;
  dial: Dial;
  seen: Seen[];
  /** The addresses a connection was opened to. */
  dialled: string[];
  /** What a name leads to, PUBLIC when it isn't there. */
  names: Map<string, string[]>;
  answer: (how: Answers) => void;
  reset: () => void;
  stop: () => Promise<void>;
};

/** Has Chrome take this one certificate, and no other it wouldn't. */
export function chromeFlags(ca: string): string[] {
  const key = new X509Certificate(ca).publicKey.export({ type: "spki", format: "der" });
  const known = createHash("sha256").update(key).digest("base64");
  return [`--ignore-certificate-errors-spki-list=${known}`];
}

export async function fakeStaging(): Promise<FakeStaging> {
  const dir = await mkdtemp(join(tmpdir(), "wake-staging-"));
  const [key, cert] = [join(dir, "key.pem"), join(dir, "cert.pem")];
  // RSA: Bun doesn't take what openssl makes for EC here.
  const made = Bun.spawnSync(
    [
      ...["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2"],
      ...["-keyout", key, "-out", cert, "-subj", "/CN=staging.example"],
      ...["-addext", "subjectAltName=DNS:staging.example,DNS:*.staging.example"],
    ],
    { stdout: "ignore", stderr: "pipe" },
  );
  if (!made.success) throw new Error(made.stderr.toString());
  const ca = await Bun.file(cert).text();
  const nothing: Answers = () => new Response("nothing here", { status: 404 });
  let answers = nothing;
  const seen: Seen[] = [];
  const dialled: string[] = [];
  const names = new Map<string, string[]>();
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    // One that hangs in a test hangs until Wake ends it.
    idleTimeout: 0,
    tls: { key: await Bun.file(key).text(), cert: ca },
    fetch: async (request) => {
      const url = new URL(request.url);
      const one = {
        host: request.headers.get("host") ?? "",
        method: request.method,
        path: `${url.pathname}${url.search}`,
        headers: request.headers,
      };
      seen.push(one);
      return await answers(one);
    },
  });
  return {
    ca,
    seen,
    dialled,
    names,
    dial: {
      lookup: async (host) => names.get(host) ?? [PUBLIC],
      connect: (address) => {
        dialled.push(address);
        return connect({ host: "127.0.0.1", port: server.port ?? 0 });
      },
    },
    answer: (how) => {
      answers = how;
    },
    reset: () => {
      answers = nothing;
      seen.length = 0;
      dialled.length = 0;
      names.clear();
    },
    stop: async () => {
      // Not waited for: a request a test left hanging would hold it.
      void server.stop(true);
      await rm(dir, { recursive: true, force: true });
    },
  };
}
