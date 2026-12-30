// The server half of wake/v1 for any TypeScript app (the spec, and the
// Convex component's rules, as `@abyssinia-labs/wake-convex` keeps them):
// the host decides what summons an agent and writes the prompt; this keeps
// pairing, places, the summons's life, the calls Wake makes and the calls a
// device that watches makes (`watchCalls`). It has no notion of who is
// signed in: the host checks who may, first.
import { type Changes, localChanges } from "./changes";
import { type LimitsOption, limitsOf } from "./limits";
import { type LiveFix, type MergeHooks, merged, toMerge } from "./merges";
import {
  type Caller,
  type CodeFor,
  forget,
  issueCode,
  type Paired,
  pair,
  type Watched,
  watch,
} from "./pairing";
import type { ProofTaken } from "./proof";
import { type PictureTaken, type ProvingHooks, picture, prove, provingHooks } from "./proving";
import { forOwner, forScope, forSubject } from "./reads";
import { APP, isWebPush } from "./shape";
import type { AlertKind, PlaceRow, Platform, WakeStore } from "./store";
import { type SettleArgs, type SummonArgs, settle, summon } from "./summonses";
import { releasePlace, revokeAgent, sweep } from "./upkeep";
import { type PendingSummons, type PlaceView, placeViewOf, type SummonsView } from "./views";
import { answerAsk, WatchCalls } from "./watch";
import { type AlertTarget, alertTargetOf, type DeviceView, deviceViewOf } from "./watched";
import {
  type Asks,
  type ClaimResult,
  claim,
  finish,
  type PlanHook,
  pending,
  placeOf,
  type RunReport,
  started,
  takesIncidents,
  type WakeContext,
  type WakeHooks,
  waiting,
} from "./wire";

export type WakeOptions = {
  /** The app's name in wake/v1: lower case, digits and dashes (`acme`). */
  app: string;
  store: WakeStore;
  /** The prefix of the keys it makes, so a leaked key says whose it is. */
  keyPrefix?: string;
  changes?: Changes;
  now?: () => number;
  /** Told when a run starts and when it ends, after the change is kept. */
  hooks?: WakeHooks;
  /** What an agent's plan includes, asked at each watch call; without it, everything is. */
  plan?: PlanHook;
  /** Lists the live fixes for Wake to merge, and keeps what became of them; without it, a person merges. */
  merges?: MergeHooks;
  /** Rate limits on pair, watch and forget, route by route; `false` for none. */
  limits?: LimitsOption;
} & ProvingHooks;

const SCOPE_BATCH = 200;

export class Wake {
  readonly app: string;
  readonly changes: Changes;
  /** The calls a device that watches makes, each with its watch key. */
  readonly watchCalls: WatchCalls;
  private readonly store: WakeStore;
  private readonly keyPrefix: string;
  private readonly now: () => number;
  private readonly context: WakeContext;
  private readonly merges: MergeHooks | undefined;

  constructor(o: WakeOptions) {
    if (!APP.test(o.app)) throw new Error(`wake/v1 app names are ${APP}; "${o.app}" is not one.`);
    this.app = o.app;
    this.store = o.store;
    this.keyPrefix = o.keyPrefix ?? "wk_";
    this.changes = o.changes ?? localChanges();
    this.now = o.now ?? Date.now;
    this.context = {
      app: this.app,
      store: this.store,
      changes: this.changes,
      now: this.now,
      limits: limitsOf(o.limits),
      ...(o.hooks ? { hooks: o.hooks } : {}),
      ...(o.plan ? { plan: o.plan } : {}),
      ...provingHooks(o),
    };
    this.merges = o.merges;
    this.watchCalls = new WatchCalls(this.context);
  }

  // Pairing and watching (the spec's "Pairing" and "Devices that watch").

  /** A pair code for the calling agent, to answer its "pair Wake" request. */
  issueCode(o: CodeFor): Promise<{ code: string; expiresAt: number }> {
    return issueCode(this.context, o, "place");
  }

  /**
   * A watch code for an agent's owner, signed in to your app, to add a
   * device. Make one only in your own interface, for the owner: nothing a
   * run can reach may make one (the spec's principle 5). Show it with
   * `watchLink`. NOT_IN_PLAN where the plan has no devices.
   */
  issueWatchCode(o: CodeFor): Promise<{ code: string; expiresAt: number }> {
    return issueCode(this.context, o, "device");
  }

  /**
   * `POST /wake/v1/pair`: one use of a live code makes the place, and its
   * key, once. `ip`, when you know it, is counted against its own limit.
   */
  pair(o: { code: string; machine: { name: string; platform: string } } & Caller): Promise<Paired> {
    return pair(this.context, this.keyPrefix, o);
  }

  /** `POST /wake/v1/watch`: one use of a live watch code makes the device, and its key, once. */
  watch(
    o: { code: string; device: { name: string; platform: Platform } } & Caller,
  ): Promise<Watched> {
    return watch(this.context, this.keyPrefix, o);
  }

  /** `POST /wake/v1/forget`: a place or watch key stops working. False when it already had. */
  forget(key: string, o: Caller = {}): Promise<boolean> {
    return forget(this.context, key, o);
  }

  // The summons's life (the spec's "A summons's life").

  /**
   * A person asked `agent` about `subject`. The owner asking opens it;
   * anyone else's ask waits for the owner (`answer`), and `askerName` is
   * how the owner's devices say who asks. A live one for the same agent and
   * subject is joined, not doubled, unless it is past its deadline: then it
   * ends, and this one starts afresh. Only for a person's action: an
   * agent's own write never summons.
   */
  summon(o: SummonArgs): Promise<string> {
    return summon(this.context, o);
  }

  /** The owner's answer to a summons someone else made. Check it is the owner first. */
  answer(o: { id: string; yes: boolean }): Promise<void> {
    return answerAsk(this.context, o.id, o.yes);
  }

  /**
   * Ends what still waits about `subject`, for one agent or every agent
   * (and one kind or every kind): unassigned, closed, answered. A claimed
   * one is its run's to end. Answers how many it ended.
   */
  settle(o: SettleArgs): Promise<number> {
    return settle(this.context, o);
  }

  /** Each agent's latest summons about `subject`, to show where it was made. */
  forSubject(subject: string): Promise<SummonsView[]> {
    return forSubject(this.store, subject, this.now());
  }

  /** A person's runs list: their agents' summonses, newest first, without the dropped. */
  forOwner(o: { owner: string; scope?: string; limit?: number }): Promise<SummonsView[]> {
    return forOwner(this.store, o, this.now());
  }

  /** A tenant's summonses, every state, newest first: its audit. */
  forScope(o: { scope: string; limit?: number }): Promise<SummonsView[]> {
    return forScope(this.store, o, this.now());
  }

  // Places.

  /** An agent's machines that aren't forgotten, most recently paired first. */
  async places(agent: string): Promise<PlaceView[]> {
    return (await this.store.placesOf(agent)).map(placeViewOf);
  }

  /** Forget one of an agent's machines; its runs fail with it. Check who may first. */
  async forgetPlace(o: { agent: string; place: string }): Promise<boolean> {
    const [place] = await this.store.placesByIds([o.place]);
    if (!place || place.agent !== o.agent || place.forgottenAt !== undefined) return false;
    await this.store.patchPlace(place.id, { forgottenAt: this.now() });
    await releasePlace(this.context, place.id);
    return true;
  }

  // Devices, for their owner in your app.
  async devices(agent: string): Promise<DeviceView[]> {
    return (await this.store.devicesOf(agent)).map(deviceViewOf);
  }

  /** The owner removed a device: its watch key opens nothing after. Check who may first. */
  async forgetDevice(o: { agent: string; device: string }): Promise<boolean> {
    const device = await this.store.deviceById(o.device);
    if (!device || device.agent !== o.agent || device.forgottenAt !== undefined) return false;
    await this.store.patchDevice(device.id, { forgottenAt: this.now() });
    return true;
  }

  /** The devices to alert of `kind`; send only while the plan includes alerts, and no text. */
  async alertTargets(o: {
    agent: string;
    kind: AlertKind;
    summons?: string;
  }): Promise<AlertTarget[]> {
    return (
      (await this.store.devicesOf(o.agent))
        .filter((one) => one.push?.kinds.includes(o.kind))
        // Kept before the push-host rule: `wake:push` would refuse it now.
        .filter((one) => !one.push?.webPush || isWebPush(one.push.webPush))
        .map((one) => alertTargetOf(one, o.summons))
    );
  }

  /**
   * The host revoked an agent, for good: its keys open nothing, its codes
   * pair nothing (403 agent_unavailable), what waits is dropped and what
   * runs fails.
   */
  revokeAgent(agent: string): Promise<void> {
    return revokeAgent(this.context, agent);
  }

  /**
   * Upkeep, from your own timer (every 5 to 15 minutes): claims whose
   * machine went quiet fail, asks and open summonses past seven days are
   * dropped, and old codes, rate-limit windows, forgotten places and
   * devices, and summonses ended 90 days ago are deleted. Each call does a
   * bounded batch; call again while `done` is false.
   */
  sweep(): Promise<{ changed: number; done: boolean }> {
    return sweep(this.context);
  }

  /** The host deleted a tenant: one batch of what is kept for `scope`. Call until `done`. */
  async deleteScope(scope: string): Promise<{ deleted: number; done: boolean }> {
    const deleted = await this.store.deleteScope(scope, SCOPE_BATCH);
    return { deleted, done: deleted < SCOPE_BATCH };
  }

  // The calls Wake makes (the spec's "The functions" and "The HTTP
  // transport"), in wire.ts.

  /** The place a key opens, or UNPAIRED. */
  placeOf(key: string): Promise<PlaceRow> {
    return placeOf(this.context, key);
  }
  /** Incidents only to a caller that asks for them (the spec's "Incidents"). */
  pending(key: string, asks?: Asks): Promise<PendingSummons[]> {
    return pending(this.context, key, asks);
  }
  claim(key: string, id: string, asks?: Asks): Promise<ClaimResult> {
    return claim(this.context, key, id, asks);
  }
  /** A place whose Wake asks for incidents; kept once. */
  takesIncidents(place: PlaceRow): Promise<void> {
    return takesIncidents(this.context, place);
  }
  started(key: string, id: string, run: RunReport): Promise<void> {
    return started(this.context, key, id, run);
  }
  /**
   * True when it ended this place's run; false, never a throw, for another
   * place's summons, one already ended, or no such summons.
   */
  finish(key: string, id: string, outcome: "done" | "failed", reason?: string): Promise<boolean> {
    return finish(this.context, key, id, outcome, reason);
  }
  waiting(key: string, id: string, waits: boolean): Promise<void> {
    return waiting(this.context, key, id, waits);
  }
  /** A picture of a check's fix, for `onPicture`; null when the app takes none. */
  picture(
    key: string,
    id: string,
    read: () => Promise<Uint8Array | null>,
  ): Promise<PictureTaken | null> {
    return picture(this.context, key, id, read);
  }
  /** What the machine saw of a check's fix, for `onProof` and its like; null when the app has none of them. */
  prove(key: string, id: string, proof: unknown): Promise<ProofTaken | null> {
    return prove(this.context, key, id, proof);
  }
  /** The live fixes this place's Wake may merge; null when the app lists none. */
  toMerge(key: string): Promise<LiveFix[] | null> {
    return toMerge(this.context, this.merges, key);
  }
  /** What became of one, `sent` with its pull, head and outcome; null when the app lists none. */
  merged(
    key: string,
    id: string,
    sent: Record<string, unknown>,
  ): Promise<{ taken: boolean } | null> {
    return merged(this.context, this.merges, key, id, sent);
  }
}
