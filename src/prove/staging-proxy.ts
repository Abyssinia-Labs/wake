// The one way out for what a proof does on staging: a proxy in Wake, on this
// machine alone, that opens a connection only to a host the owner listed. It
// looks the name up itself, refuses it unless every address is a public one,
// and connects to the very address it looked at, so a name that answers
// differently a moment later leads nowhere else. What goes through is TLS it
// can't read: the certificate is checked by whoever asked.
import { lookup as lookUp } from "node:dns/promises";
import { connect, createServer, isIPv4, type Socket } from "node:net";
import { isPublic } from "./addresses";

export type Dial = {
  /** Every address of a name. */
  lookup: (host: string) => Promise<string[]>;
  connect: (address: string, port: number) => Socket;
};

const dial: Dial = {
  lookup: async (host) => (await lookUp(host, { all: true })).map((one) => one.address),
  connect: (address, port) => connect({ host: address, port }),
};

export type Way = {
  /** Its address, with a password no other program on this machine has. */
  proxy: string;
  /** What it refused, in words, newest last. */
  refused: readonly string[];
  close: () => void;
};

/**
 * What a browser is told that comes without the password, since Chrome sends
 * one only once it is asked. Never what Wake's own fetch gets: Bun would give
 * it back as the host's answer.
 */
const ASKED =
  'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="wake"\r\nConnection: close\r\nContent-Length: 0\r\n\r\n';

const MOST_HEAD = 8 * 1024;
const CONNECT_MS = 10_000;

/** Opens the proxy for these, each `host:port` as in a `CONNECT`. */
export async function openWay(
  allowed: ReadonlySet<string>,
  how: Dial = dial,
  { browser = false }: { browser?: boolean } = {},
): Promise<Way> {
  const password = crypto.randomUUID();
  const authorization = `Basic ${Buffer.from(`wake:${password}`).toString("base64")}`;
  const refused: string[] = [];
  const sockets = new Set<Socket>();
  const keep = (socket: Socket): void => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    // One that broke off is its other end's to notice.
    socket.on("error", () => socket.destroy());
  };

  // Dropped without a word: Bun gives a proxy's own 403 back as if the host had said it.
  const refuse = (client: Socket, why: string): void => {
    refused.push(why);
    client.destroy();
  };

  const tunnel = async (client: Socket, head: string, rest: Buffer): Promise<void> => {
    const [first = "", ...lines] = head.split("\r\n");
    const [, host = "", port = ""] = first.match(/^CONNECT ([^\s:]+):(\d+) HTTP\/1\.[01]$/) ?? [];
    const said = lines.find((line) => /^proxy-authorization:/i.test(line));
    if (said === undefined && browser) return void client.end(ASKED);
    if (said?.slice(said.indexOf(":") + 1).trim() !== authorization) {
      return refuse(client, "someone else on this machine");
    }
    const target = `${host.toLowerCase()}:${port}`;
    if (!allowed.has(target)) return refuse(client, `${target || first} isn't listed`);
    const addresses = await how.lookup(host).catch(() => []);
    // Every network has IPv4, and not every one IPv6; which comes first is the resolver's whim.
    const address = addresses.find((one) => isIPv4(one)) ?? addresses[0];
    if (!address) return refuse(client, `${host} has no address`);
    if (!addresses.every(isPublic)) {
      return refuse(client, `${host} leads to an address inside a network`);
    }
    if (client.destroyed) return;
    const server = how.connect(address, Number(port));
    keep(server);
    server.setTimeout(CONNECT_MS, () => server.destroy());
    server.on("close", () => client.destroy());
    client.on("close", () => server.destroy());
    server.on("connect", () => {
      server.setTimeout(0);
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (rest.length > 0) server.write(rest);
      client.pipe(server);
      server.pipe(client);
      client.resume();
    });
  };

  const listening = createServer((client) => {
    keep(client);
    let had = Buffer.alloc(0);
    const read = (chunk: Buffer): void => {
      had = Buffer.concat([had, chunk]);
      const end = had.indexOf("\r\n\r\n");
      if (end < 0) {
        if (had.length > MOST_HEAD) client.destroy();
        return;
      }
      client.off("data", read);
      client.pause();
      void tunnel(client, had.subarray(0, end).toString("latin1"), had.subarray(end + 4));
    };
    client.on("data", read);
  });
  await new Promise<void>((resolve, reject) => {
    listening.once("error", reject);
    listening.listen(0, "127.0.0.1", resolve);
  });
  const at = listening.address();
  const port = typeof at === "object" && at ? at.port : 0;
  return {
    proxy: `http://wake:${password}@127.0.0.1:${port}`,
    refused,
    close: () => {
      listening.close();
      for (const one of sockets) one.destroy();
    },
  };
}
