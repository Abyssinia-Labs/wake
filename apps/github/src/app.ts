// The bridge as one Fetch handler (WAK-4), so it runs on Workers, Bun or
// Node alike: wake/v1 over HTTP for Wake and for devices that watch,
// GitHub's webhook, and the pages to install the app, pair and add a device. Storage is wake-server's store and the
// bridge's own table, on Postgres (db.ts) or SQLite / D1 (db-sqlite.ts).
import {
  discovery,
  pairCommand,
  type Tool,
  Wake,
  type WakeStore,
  wakeHandler,
} from "@abyssinia-labs/wake-server";
import { agentId, ownerId, TOOL_NAMES, TOOLS } from "./commands";
import type { Asks } from "./db";
import { devicePlan, devicesRoute } from "./devices";
import { gitHub } from "./github";
import { githubHooks } from "./hooks";
import type { Kv } from "./kv";
import { signIn, signInCallback } from "./oauth";
import { orgPage } from "./org";
import { home, notFound, pairPage } from "./pages";
import { type Obj, obj } from "./payload";
import { sessionOf, signedOut } from "./session";
import { signedByGitHub } from "./signature";
import { handleEvent } from "./webhook";

export type BridgeConfig = {
  /** Where the bridge is served, `https://github.wakectl.dev`. */
  origin: string;
  appId: string;
  appSlug: string;
  privateKey: string;
  webhookSecret: string;
  clientId: string;
  clientSecret: string;
  sessionSecret: string;
  /** For hosts with a request time limit: end each pending stream sooner. */
  maxStreamMs?: number;
  /** The Marketplace listing's webhook secret, when it isn't the app's (WAK-22). */
  marketplaceSecret?: string;
};

type Storage = { store: WakeStore; asks: Asks; kv: Kv };

/** The bridge's Wake, the same for its requests and its sweep, so an end posts its comment either way. */
function bridgeWake(storage: Storage, github: ReturnType<typeof gitHub>, now?: () => number): Wake {
  return new Wake({
    app: "github",
    store: storage.store,
    keyPrefix: "ghw_",
    hooks: githubHooks(storage.asks, github),
    plan: devicePlan(storage.kv),
    ...(now ? { now } : {}),
  });
}

/** Sweep rounds a scheduled run takes at most: 10 of wake-server's batches of 100 per kind. */
export const SWEEP_ROUNDS = 10;

/**
 * The bridge's upkeep, run by the Worker's cron (wrangler.jsonc): wake-server
 * 0.6 ends quiet claims, unanswered asks and untaken summonses, and deletes
 * what is done with, only in a sweep. Rounds until there is nothing more, or
 * SWEEP_ROUNDS; the next cron takes up the rest.
 */
export function createSweep(
  storage: Storage,
  config: Pick<BridgeConfig, "appId" | "privateKey">,
  fetcher: typeof fetch = fetch,
  now?: () => number,
): () => Promise<{ changed: number; rounds: number; done: boolean }> {
  const wake = bridgeWake(
    storage,
    gitHub({ appId: config.appId, privateKey: config.privateKey }, fetcher),
    now,
  );
  return async () => {
    let changed = 0;
    for (let round = 1; round <= SWEEP_ROUNDS; round++) {
      const swept = await wake.sweep();
      changed += swept.changed;
      if (swept.done) return { changed, rounds: round, done: true };
    }
    return { changed, rounds: SWEEP_ROUNDS, done: false };
  };
}

export function createBridge(
  storage: Storage,
  config: BridgeConfig,
  fetcher: typeof fetch = fetch,
): (req: Request) => Promise<Response> {
  const github = gitHub({ appId: config.appId, privateKey: config.privateKey }, fetcher);
  const { asks, kv } = storage;
  const wake = bridgeWake(storage, github);
  const routes = wakeHandler(wake, config.maxStreamMs ? { maxStreamMs: config.maxStreamMs } : {});
  const host = new URL(config.origin).host;

  return async (req) => {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) return (await routes(req)) ?? notFound();
    if (url.pathname === "/.well-known/wake") {
      return Response.json(discovery({ httpBase: `${config.origin}/api` }));
    }
    if (req.method === "POST" && url.pathname === "/github/webhook") {
      const body = await req.text();
      const signature = req.headers.get("x-hub-signature-256");
      const signed =
        (await signedByGitHub(config.webhookSecret, body, signature)) ||
        (config.marketplaceSecret !== undefined &&
          (await signedByGitHub(config.marketplaceSecret, body, signature)));
      if (!signed) return new Response("Bad signature", { status: 401 });
      const payload: unknown = JSON.parse(body);
      const handled = await handleEvent(
        { wake, asks, github, kv, origin: config.origin },
        req.headers.get("x-github-event") ?? "",
        obj(payload) ?? ({} as Obj),
      );
      return Response.json(handled, { status: 202 });
    }
    if (url.pathname === "/auth/login") return await signIn(config);
    if (url.pathname === "/auth/callback") return await signInCallback(config, req, fetcher);
    if (req.method === "POST" && url.pathname === "/auth/logout") {
      return new Response(null, {
        status: 303,
        headers: { location: "/", "set-cookie": signedOut },
      });
    }
    const who = await sessionOf(config.sessionSecret, req);
    const org = url.pathname.match(/^\/org\/([A-Za-z0-9-]{1,39})\/?$/)?.[1];
    if (org) {
      if (!who) return Response.redirect(`${config.origin}/auth/login`, 303);
      return await orgPage({ wake, asks, github, kv, origin: config.origin }, req, who, org);
    }
    if (url.pathname === "/devices") {
      if (!who) return Response.redirect(`${config.origin}/auth/login`, 303);
      return await devicesRoute({ wake, kv, origin: config.origin }, req, who);
    }
    if (url.pathname === "/pair") {
      if (!who) return Response.redirect(`${config.origin}/auth/login`, 303);
      let code: { tool: Tool; command: string } | undefined;
      if (req.method === "POST") {
        // A form from this site only: the session cookie is Lax, and this checks the rest.
        if (req.headers.get("origin") !== config.origin)
          return new Response("Forbidden", { status: 403 });
        const form = await req.formData();
        const tool = TOOLS.find((one) => one === form.get("tool"));
        if (!tool) return new Response("Which tool?", { status: 400 });
        const issued = await wake.issueCode({
          agent: agentId(who.id, tool),
          agentName: TOOL_NAMES[tool],
          owner: ownerId(who.id),
          tool,
        });
        code = { tool, command: pairCommand(host, issued.code) };
      }
      const places = Object.fromEntries(
        await Promise.all(
          TOOLS.map(async (tool) => [tool, await wake.places(agentId(who.id, tool))]),
        ),
      ) as Record<Tool, Awaited<ReturnType<typeof wake.places>>>;
      return pairPage({ login: who.login, places, ...(code ? { code } : {}) });
    }
    if (url.pathname === "/") {
      return home({
        installUrl: `https://github.com/apps/${config.appSlug}/installations/new`,
        signedIn: who !== null,
      });
    }
    return notFound();
  };
}
