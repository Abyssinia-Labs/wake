// `POST /wake/v1/pair`, `POST /wake/v1/watch` and `POST /wake/v1/forget`
// (the spec's "Pairing" and "Devices that watch"), mounted in the host's
// `convex/http.ts`. They run in the host, as HTTP actions must, so place
// and watch keys are made with real randomness here and only their hashes
// reach the component. Anyone on the internet can reach them, so each try
// is counted against limits (component/limits.ts) in the same mutation
// that tries it.
import {
  type GenericActionCtx,
  type GenericDataModel,
  type HttpRouter,
  httpActionGeneric,
} from "convex/server";
import type { ComponentApi } from "../component/_generated/component.js";
import { hashSecret, newPlaceKey, normalizeCode } from "../component/keys.js";
import { APP, cleanName, isDevice, isPlatform } from "../component/shape.js";
import {
  bodyOf,
  CORS,
  type GuardOptions,
  guardOf,
  json,
  rateLimited,
  refuse,
  text,
  withCors,
} from "./http.js";
import { both, handlePicture, type PictureHooks } from "./pictures.js";

export { type GuardOptions, type LimitsOption, trustHeader } from "./http.js";

type Ctx = Pick<GenericActionCtx<GenericDataModel>, "runMutation">;
type RouteOptions = GuardOptions & { app: string; keyPrefix?: string };
type Redeemed =
  | { agent: string; agentName: string; tool?: "claude" | "codex" | "cursor" }
  | { refused: "code_invalid" | "agent_unavailable" }
  | { refused: "rate_limited"; retryAfter: number; locked: boolean };

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

/** A code's refusal as the spec answers it. */
function refusalOf(result: Extract<Redeemed, { refused: string }>, again: string): Response {
  if (result.refused === "rate_limited") return rateLimited(result);
  if (result.refused === "agent_unavailable") {
    return refuse(403, "agent_unavailable", "This agent can no longer pair. Ask in the app.");
  }
  return refuse(
    400,
    "code_invalid",
    `That code is wrong, used or older than ten minutes. ${again}`,
  );
}

function agentOf(result: { agent: string; agentName: string; tool?: string }) {
  return {
    id: result.agent,
    name: result.agentName,
    ...(result.tool === undefined ? {} : { tool: result.tool }),
  };
}

/** `POST /wake/v1/pair`: `{ code, machine: { name, platform } }` → the place key, once. */
export async function handlePair(
  ctx: Ctx,
  req: Request,
  component: ComponentApi,
  o: RouteOptions,
): Promise<Response> {
  const body = await bodyOf(req);
  const machine = record(body.machine);
  const code = text(body.code, 20);
  const name = text(machine.name, 100);
  const platform = text(machine.platform, 40);
  if (!code || !name || !platform || !isPlatform(platform)) {
    return refuse(400, "invalid_body", "Send { code, machine: { name, platform } }.");
  }
  const placeKey = newPlaceKey(o.keyPrefix);
  const result: Redeemed = await ctx.runMutation(component.places.pair, {
    codeHash: await hashSecret(normalizeCode(code)),
    keyHash: await hashSecret(placeKey),
    // Wake sends the machine's own name; the owner's devices show it.
    machine: cleanName(name),
    platform,
    ...(await guardOf(req, "pair", o)),
  });
  if ("refused" in result) {
    return refusalOf(result, "Ask your agent for a new one.");
  }
  return json(200, { placeKey, app: o.app, agent: agentOf(result) });
}

/** `POST /wake/v1/watch`: `{ code, device: { name, platform } }` → the watch key, once. */
export async function handleWatch(
  ctx: Ctx,
  req: Request,
  component: ComponentApi,
  o: RouteOptions,
): Promise<Response> {
  const body = await bodyOf(req);
  const device = record(body.device);
  const code = text(body.code, 20);
  const { name, platform } = device;
  if (
    !code ||
    typeof name !== "string" ||
    (platform !== "ios" && platform !== "darwin" && platform !== "web") ||
    !isDevice({ name, platform })
  ) {
    return refuse(400, "invalid_body", "Send { code, device: { name, platform } }.");
  }
  const watchKey = newPlaceKey(o.keyPrefix);
  const result: Redeemed = await ctx.runMutation(component.devices.watch, {
    codeHash: await hashSecret(normalizeCode(code)),
    keyHash: await hashSecret(watchKey),
    name,
    platform,
    ...(await guardOf(req, "watch", o)),
  });
  if ("refused" in result) {
    return refusalOf(result, "Make a new one in the app.");
  }
  return json(200, { watchKey, app: o.app, agent: agentOf(result) });
}

/** A place key or a watch key stops working; each opens only its own kind of door. */
export async function handleForget(
  ctx: Ctx,
  req: Request,
  component: ComponentApi,
  o: GuardOptions = {},
): Promise<Response> {
  const key = req.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!key) return refuse(401, "unpaired", "Send the place or watch key as a bearer token.");
  const result = await ctx.runMutation(component.places.forgetKey, {
    keyHash: await hashSecret(key),
    ...(await guardOf(req, "forget", o)),
  });
  if ("refused" in result) return rateLimited(result);
  return result.result === "forgotten"
    ? new Response(null, { status: 204 })
    : refuse(401, "unpaired", "No such key.");
}

/**
 * Mounts the routes in the host's router, pair, watch and forget:
 *
 *   registerRoutes(http, components.wake, { app: "acme" });
 *
 * With `devices: false`, an app that makes no watch codes leaves `watch`
 * unmounted, and `wakectl check` sees devices aren't served (the spec's
 * "Devices that watch": such an app serves none of it). `limits` and
 * `clientIp` are the rate limits' (http.ts).
 *
 * With `discovery`, it also serves `/.well-known/wake`, for an app whose
 * domain is its Convex site; any other app serves `discovery()` itself.
 */
export function registerRoutes<DataModel extends GenericDataModel = GenericDataModel>(
  http: HttpRouter,
  component: ComponentApi,
  o: RouteOptions & {
    /** False for an app that makes no watch codes: `watch` isn't mounted, so it is 404. */
    devices?: boolean;
    discovery?: { convexUrl: string; httpBase: string };
    /** Takes pictures of a fix on staging, as `exposeProve` has them too; without it the route isn't there, and Wake sends none. */
    pictures?: PictureHooks<DataModel>;
  },
): void {
  if (!APP.test(o.app)) throw new Error(`wake/v1 app names are ${APP}; "${o.app}" is not one.`);
  // Where Wake and `wakectl check` look, under `httpBase`: not configurable.
  const prefix = "/wake/v1";
  http.route({
    path: `${prefix}/pair`,
    method: "POST",
    handler: httpActionGeneric((ctx, req) => handlePair(ctx, req, component, o)),
  });
  const devices = o.devices !== false;
  if (devices) {
    http.route({
      path: `${prefix}/watch`,
      method: "POST",
      handler: httpActionGeneric(async (ctx, req) =>
        withCors(await handleWatch(ctx, req, component, o)),
      ),
    });
  }
  http.route({
    path: `${prefix}/forget`,
    method: "POST",
    handler: httpActionGeneric(async (ctx, req) =>
      withCors(await handleForget(ctx, req, component, o)),
    ),
  });
  for (const path of devices ? ["watch", "forget"] : ["forget"]) {
    http.route({
      path: `${prefix}/${path}`,
      method: "OPTIONS",
      handler: httpActionGeneric(async () => new Response(null, { status: 204, headers: CORS })),
    });
  }
  const pictures = both(o.pictures);
  if (pictures) {
    http.route({
      path: `${prefix}/prove/picture`,
      method: "POST",
      handler: httpActionGeneric((ctx, req) =>
        // The host's own tables, which this package can't know.
        handlePicture(
          ctx as unknown as GenericActionCtx<DataModel>,
          req,
          component,
          pictures.store,
        ),
      ),
    });
  }
  const found = o.discovery;
  if (found) {
    // A trailing slash would make Wake's routes `//wake/v1/...`.
    const httpBase = found.httpBase.replace(/\/+$/, "");
    http.route({
      path: "/.well-known/wake",
      method: "GET",
      handler: httpActionGeneric(async () =>
        json(200, { version: "wake/v1", convexUrl: found.convexUrl, httpBase }),
      ),
    });
  }
}
