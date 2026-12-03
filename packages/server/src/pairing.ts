// Codes traded for keys (the spec's "Pairing" and "Devices that watch"): a
// code made for one agent, spent once for a key kept only as its hash. A
// pair code becomes a place, which runs; a watch code becomes a device,
// which watches. Only the host makes a watch code, for the agent's owner
// signed in there: no route does (principle 5). Pair, watch and forget
// are open to anyone, so each runs inside the rate limits (limits.ts).
import { WakeError } from "./errors";
import { CODE_TTL_MS, hashSecret, newPairCode, newPlaceKey, normalizeCode } from "./keys";
import { limited } from "./limits";
import { checkCodeFor, cleanName } from "./shape";
import type { CodeRow, Platform, Tool } from "./store";
import { releasePlace } from "./upkeep";
import { planOf } from "./watch";
import type { WakeContext } from "./wire";

/** Whose code: the agent, as the key's answer names it, and its owner. */
export type CodeFor = {
  agent: string;
  agentName: string;
  owner: string;
  scope?: string;
  tool?: Tool;
};
type AgentAnswer = { id: string; name: string; tool?: Tool };
export type Paired = { placeKey: string; app: string; agent: AgentAnswer };
export type Watched = { watchKey: string; app: string; agent: AgentAnswer };
/** Who is calling a route anyone can reach, for its per-address limit; null when unknown. */
export type Caller = { ip?: string | null };

/** Live codes an agent may hold of each kind: a new one spends the oldest past this. */
export const LIVE_CODES = 3;

/** A pair code for a place, or a watch code for a device; one use, ten minutes. */
export async function issueCode(
  c: WakeContext,
  o: CodeFor,
  kind: "place" | "device",
): Promise<{ code: string; expiresAt: number }> {
  // A code Wake would refuse to pair with is never handed out.
  checkCodeFor(o);
  // A code is made only where the plan includes what it opens.
  if (kind === "device" && (await planOf(c, o)).devices !== "included") {
    throw new WakeError("NOT_IN_PLAN");
  }
  const code = newPairCode();
  const now = c.now();
  const expiresAt = now + CODE_TTL_MS;
  const row = {
    id: crypto.randomUUID(),
    ...o,
    codeHash: await hashSecret(normalizeCode(code)),
    expiresAt,
  };
  await (kind === "place" ? c.store.insertCode(row) : c.store.insertWatchCode(row));
  // Each live code is one more a guess can hit: an agent holds a few at most.
  await c.store.spendOldCodes(
    kind === "place" ? "pair" : "watch",
    o.agent,
    row.id,
    LIVE_CODES - 1,
    now,
  );
  return { code, expiresAt };
}

function answerOf(code: CodeRow): AgentAnswer {
  return { id: code.agent, name: code.agentName, ...(code.tool ? { tool: code.tool } : {}) };
}

/** A spent code whose agent was revoked pairs nothing (the spec's 403 agent_unavailable). */
async function usable(c: WakeContext, code: CodeRow | null): Promise<CodeRow> {
  if (!code) throw new WakeError("CODE_INVALID");
  if (await c.store.isRevoked(code.agent)) throw new WakeError("AGENT_UNAVAILABLE");
  return code;
}

/** `POST /wake/v1/pair`: one use of a live pair code makes the place, and its key, once. */
export async function pair(
  c: WakeContext,
  keyPrefix: string,
  o: { code: string; machine: { name: string; platform: string } } & Caller,
): Promise<Paired> {
  return await limited(c, "pair", o.ip, async () => {
    const code = await usable(
      c,
      await c.store.useCode(await hashSecret(normalizeCode(o.code)), c.now()),
    );
    const placeKey = newPlaceKey(keyPrefix);
    await c.store.insertPlace({
      id: crypto.randomUUID(),
      agent: code.agent,
      owner: code.owner,
      ...(code.scope === undefined ? {} : { scope: code.scope }),
      ...(code.tool === undefined ? {} : { tool: code.tool }),
      // Wake sends the machine's own name; the owner's devices show it.
      machine: cleanName(o.machine.name),
      platform: o.machine.platform,
      keyHash: await hashSecret(placeKey),
      pairedAt: c.now(),
    });
    return { placeKey, app: c.app, agent: answerOf(code) };
  });
}

/** `POST /wake/v1/watch`: one use of a live watch code makes the device, and its key, once. */
export async function watch(
  c: WakeContext,
  keyPrefix: string,
  o: { code: string; device: { name: string; platform: Platform } } & Caller,
): Promise<Watched> {
  return await limited(c, "watch", o.ip, async () => {
    const code = await usable(
      c,
      await c.store.useWatchCode(await hashSecret(normalizeCode(o.code)), c.now()),
    );
    const watchKey = newPlaceKey(keyPrefix);
    await c.store.insertDevice({
      id: crypto.randomUUID(),
      agent: code.agent,
      agentName: code.agentName,
      owner: code.owner,
      ...(code.scope === undefined ? {} : { scope: code.scope }),
      ...(code.tool === undefined ? {} : { tool: code.tool }),
      name: o.device.name,
      platform: o.device.platform,
      keyHash: await hashSecret(watchKey),
      madeAt: c.now(),
    });
    return { watchKey, app: c.app, agent: answerOf(code) };
  });
}

/** `POST /wake/v1/forget`: a place key or a watch key stops working. False when it already had. */
export async function forget(c: WakeContext, key: string, o: Caller = {}): Promise<boolean> {
  return await limited(
    c,
    "forget",
    o.ip,
    async () => {
      const keyHash = await hashSecret(key);
      const place = await c.store.placeByKeyHash(keyHash);
      if (place) {
        if (place.forgottenAt !== undefined) return false;
        await c.store.patchPlace(place.id, { forgottenAt: c.now() });
        // Its runs end with it: nothing else would finish them.
        await releasePlace(c, place.id);
        return true;
      }
      const device = await c.store.deviceByKeyHash(keyHash);
      if (!device || device.forgottenAt !== undefined) return false;
      await c.store.patchDevice(device.id, { forgottenAt: c.now() });
      return true;
    },
    (found) => !found,
  );
}
