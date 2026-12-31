// A paired app, live: a Convex subscription to `wake:pending` with the place
// key as its argument. The key is the whole credential (the pattern's
// contract, as amended on 2026-10-08): nobody signs in, and each function
// finds the place by the key's hash. An idle subscription costs
// nothing and nothing polls (the pattern's "Cost").
import { ConvexClient } from "convex/browser";
import { ConvexError } from "convex/values";
import type { PairedApp } from "./config";
import {
  asClaim,
  asSummonses,
  claimIncidentRef,
  claimRef,
  finishRef,
  incidentsRef,
  type Outcome,
  pendingRef,
  type RunReport,
  type Summons,
  startedRef,
  takesIncidentsRef,
  UNPAIRED,
  waitingRef,
} from "./contract";
import { asTaken, proveRef } from "./contract-prove";
import { connectHttpPlace } from "./http-place";
import { messageOf } from "./log";
import { convexMerges, type Direct, directly, type MergeCalls } from "./merge/calls";
import { soon } from "./proc-end";
import { sendPicture } from "./prove/send-picture";
import type { Place } from "./scheduler";

const PROVE_MS = 30_000;

export type LivePlace = {
  place: Place;
  /** The live fixes to merge, asked for only where that is allowed (merge/merges.ts). */
  merges: MergeCalls;
  connected(): boolean;
  close(): Promise<void>;
};

export type PlaceEvents = {
  onList: (place: Place, summonses: Summons[]) => void;
  /** The app refused the key: the place was forgotten or its agent revoked. */
  onUnpaired: (domain: string) => void;
  note: (line: string) => void;
};

/** Whether an error from a wake:* function means the key opens nothing now. */
export function isUnpairedError(error: unknown): boolean {
  if (error instanceof ConvexError) return error.data === UNPAIRED;
  return error instanceof Error && error.message.includes(UNPAIRED);
}

/** What Wake uses of Convex's client. */
export type AppClient = Pick<ConvexClient, "mutation" | "onUpdate" | "connectionState" | "close">;

/** `id` is the pairing's key in the config: the domain, or the domain and its agent. */
export function connectPlace(
  app: PairedApp,
  key: string,
  events: PlaceEvents,
  id: string = app.domain,
  clientFor: (url: string) => AppClient = (url) => new ConvexClient(url),
  directTo: (url: string) => Direct = directly,
): LivePlace {
  // The transport the app named at pairing (the spec's Discovery).
  if (app.transport === "http") return connectHttpPlace(app, key, events, id);
  const url = app.convexUrl;
  if (!url) throw new Error(`${app.domain} has no Convex deployment; pair again.`);
  const client = clientFor(url);
  let unpaired = false;

  // Convex's client leaves a call unanswered for good once it is closed, and a
  // run may still want to say how it went when its pairing is replaced.
  let isClosed = false;
  const unanswered = new Set<(why: Error) => void>();
  const closed = (): Error => new Error(`This connection to ${app.domain} is closed.`);
  const send: AppClient["mutation"] = async (...call) => {
    if (isClosed) throw closed();
    let hangUp: (why: Error) => void = () => {};
    const hungUp = new Promise<never>((_, reject) => {
      hangUp = reject;
    });
    unanswered.add(hangUp);
    try {
      return await Promise.race([client.mutation(...call), hungUp]);
    } finally {
      unanswered.delete(hangUp);
    }
  };

  const refused = (error: unknown): boolean => {
    if (!isUnpairedError(error)) return false;
    if (!unpaired) {
      unpaired = true;
      events.onUnpaired(id);
    }
    return true;
  };

  /** The two lists, each as its subscription last had it. */
  let ordinary: Summons[] = [];
  let incidents: Summons[] = [];

  const place: Place = {
    domain: id,
    claim: async (id) => {
      const ref = incidents.some((one) => one.id === id) ? claimIncidentRef : claimRef;
      try {
        return asClaim(await send(ref, { key, id }));
      } catch (error) {
        // A key that stopped working loses every race from here on.
        if (refused(error)) return { claimed: false };
        throw error;
      }
    },
    finish: async (outcome: Outcome) => {
      try {
        await send(finishRef, { ...outcome, key });
      } catch (error) {
        if (!refused(error)) throw error;
      }
    },
    started: async (id: string, run: RunReport) => {
      try {
        await send(startedRef, { key, id, run });
        return true;
      } catch (error) {
        // `wake:started` is optional, and a production deployment says only
        // "Server Error" for a function it lacks: either way the agent says
        // it is on it instead.
        refused(error);
        return false;
      }
    },
    // Optional as `wake:started` is, and failing the same way where it is missing.
    waiting: async (id: string, waiting: boolean) => {
      try {
        await send(waitingRef, { key, id, waiting });
        return true;
      } catch (error) {
        refused(error);
        return false;
      }
    },
    // Optional too, and failing the same way.
    prove: async (id, proof, signal) => {
      try {
        // Convex's client has no way to take a call back: it is only not waited for.
        const sent = send(proveRef, { key, id, proof }).then(asTaken);
        return await soon(sent, PROVE_MS, null, signal);
      } catch (error) {
        refused(error);
        return null;
      }
    },
    picture: (id, jpeg, signal) => sendPicture(app, key, id, jpeg, signal),
  };

  /** The summonses in one list, those Wake can't read said and left out. */
  const read = (value: unknown): Summons[] | null => {
    try {
      const { summonses, rejected } = asSummonses(value);
      if (rejected > 0) {
        events.note(`${app.domain} listed ${rejected} summons Wake cannot read; update Wake?`);
      }
      return summonses;
    } catch (error) {
      events.note(messageOf(error));
      return null;
    }
  };

  client.onUpdate(
    pendingRef,
    { key },
    (value) => {
      const listed = read(value);
      if (!listed) return;
      ordinary = listed;
      events.onList(place, [...incidents, ...ordinary]);
    },
    (error) => {
      if (!refused(error)) events.note(`${app.domain}: ${messageOf(error)}`);
    },
  );

  // Incidents apart (the spec's "Incidents"). An app without them lacks the
  // three functions, and its subscription fails with nothing to say. The
  // first answer shows it has them, and is when it is told this Wake takes them.
  let told = false;
  client.onUpdate(
    incidentsRef,
    { key },
    (value) => {
      if (!told) {
        told = true;
        send(takesIncidentsRef, { key }).catch((error) => {
          told = false;
          refused(error);
        });
      }
      const listed = read(value);
      if (!listed) return;
      incidents = listed;
      events.onList(place, [...incidents, ...ordinary]);
    },
    (error) => void refused(error),
  );

  return {
    place,
    merges: convexMerges(client, () => directTo(url), key, refused),
    connected: () => client.connectionState().isWebSocketConnected && !unpaired,
    close: () => {
      isClosed = true;
      for (const hangUp of unanswered) hangUp(closed());
      return client.close();
    },
  };
}
