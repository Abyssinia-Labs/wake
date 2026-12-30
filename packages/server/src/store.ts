// What the server half keeps, and the storage it needs to keep it: places,
// codes and summonses, and the devices that watch with their watch codes,
// behind a small interface, so Postgres through Drizzle is one
// implementation and another database can be the next. Ids from the host
// (its agents, people, tickets) are strings: `agent`, `owner`, `subject`,
// `scope`.
import type { IncidentInfo } from "./incidents";

export type Tool = "claude" | "codex" | "cursor";
export type State = "asking" | "open" | "claimed" | "done" | "failed" | "dropped";
export type Target = { kind: string; ref: string; url: string };
/** What `started` says about a claimed summons's run. */
export type RunInfo = {
  name: string;
  tool: Tool;
  session?: string;
  machine: string;
  startedAt: number;
};

/** Wake on one machine, paired to one agent. Its key is kept as a hash. */
export type PlaceRow = {
  id: string;
  agent: string;
  owner: string;
  scope?: string;
  tool?: Tool;
  machine: string;
  platform: string;
  keyHash: string;
  pairedAt: number;
  lastSeenAt?: number;
  /** When it last won a claim, for its owner's devices (`wake:places`). */
  lastClaimAt?: number;
  /** When its Wake first asked for incidents: one that never did can't take them. */
  incidentsAt?: number;
  forgottenAt?: number;
};

/** A pair code, or a watch code: one use, ten minutes, kept as a hash. */
export type CodeRow = {
  id: string;
  agent: string;
  agentName: string;
  owner: string;
  scope?: string;
  tool?: Tool;
  codeHash: string;
  expiresAt: number;
  usedAt?: number;
};

/** One ask of one agent about one subject (the host's ticket or page). */
export type SummonsRow = {
  id: string;
  agent: string;
  owner: string;
  askedBy: string;
  /** Who asked, as the owner's devices show an ask. */
  askerName?: string;
  scope?: string;
  subject: string;
  kind: string;
  target: Target;
  repo?: string;
  branch?: string;
  /** An incident's: the commits, and what its check may use (incidents.ts). */
  incident?: IncidentInfo;
  /**
   * What a winning claim hands the agent. Written by `insertSummons` and read
   * only by `promptOf`: every other read leaves it out (up to 64 KiB a row).
   */
  prompt?: string;
  state: State;
  at: number;
  updatedAt: number;
  /** When it last became open: thirty minutes on, unclaimed, it says so. */
  openedAt?: number;
  reason?: string;
  place?: string;
  claimedAt?: number;
  finishedAt?: number;
  run?: RunInfo;
  /** True while its claimed run waits on its owner (`wake:waiting`). */
  waiting?: boolean;
};

export type SummonsPatch = Partial<Omit<SummonsRow, "id">>;

export type Platform = "ios" | "darwin" | "web";
export type AlertKind = "ask" | "waiting" | "started" | "done" | "failed";
/** Where a device takes alerts (`wake:push`): APNs from `ios` and `darwin`, Web Push from `web`. */
export type PushRegistration = {
  kinds: AlertKind[];
  apns?: { token: string; environment: "production" | "development" };
  liveActivity?: { pushToStartToken: string };
  webPush?: { endpoint: string; keys: { p256dh: string; auth: string } };
};
/** A Live Activity's own update token, for one summons (`wake:activity`). */
export type ActivityToken = { summons: string; token: string; at: number };

/** Something the owner watches the agent on. Its watch key is kept as a hash, as a place's is. */
export type DeviceRow = {
  id: string;
  agent: string;
  agentName: string;
  owner: string;
  scope?: string;
  tool?: Tool;
  name: string;
  platform: Platform;
  keyHash: string;
  madeAt: number;
  lastSeenAt?: number;
  forgottenAt?: number;
  push?: PushRegistration;
  activities?: ActivityToken[];
};

/** A pair code's table or a watch code's: never each other's door. */
export type CodeKind = "pair" | "watch";

/**
 * What `sweepDelete` removes, each by its own index, oldest first: pair
 * codes and watch codes expired before `before`, rate-limit windows that
 * started before it, places and devices forgotten before it, and summonses
 * done, failed or dropped whose last change was before it.
 */
export type SweepTarget = "codes" | "watchCodes" | "limits" | "places" | "devices" | "summonses";

export interface WakeStore {
  insertCode(row: CodeRow): Promise<void>;
  /** Marks a live, unused code used and answers it; null for a wrong, used or expired one. */
  useCode(codeHash: string, now: number): Promise<CodeRow | null>;
  /**
   * Spends the agent's live codes of `kind` past the newest `keep`, beside
   * `newest` (the one just made), in one statement: the cap on live codes.
   */
  spendOldCodes(
    kind: CodeKind,
    agent: string,
    newest: string,
    keep: number,
    now: number,
  ): Promise<void>;
  insertPlace(row: PlaceRow): Promise<void>;
  placeByKeyHash(keyHash: string): Promise<PlaceRow | null>;
  /** These places, forgotten ones too: what names the machine a run was on. */
  placesByIds(ids: readonly string[]): Promise<PlaceRow[]>;
  /** An agent's places that aren't forgotten, most recently paired first; at most 100. */
  placesOf(agent: string): Promise<PlaceRow[]>;
  patchPlace(id: string, patch: Partial<Omit<PlaceRow, "id">>): Promise<void>;
  /** Forgets the agent's places and devices, and spends its pair and watch codes. */
  retireAgent(agent: string, now: number): Promise<void>;
  /** Keeps that the agent is revoked, for good; a second call changes nothing. */
  revoke(agent: string, now: number): Promise<void>;
  isRevoked(agent: string): Promise<boolean>;
  insertWatchCode(row: CodeRow): Promise<void>;
  /** As `useCode`, for a watch code: pair codes and watch codes never open each other's door. */
  useWatchCode(codeHash: string, now: number): Promise<CodeRow | null>;
  insertDevice(row: DeviceRow): Promise<void>;
  deviceByKeyHash(keyHash: string): Promise<DeviceRow | null>;
  deviceById(id: string): Promise<DeviceRow | null>;
  /** An agent's devices that aren't forgotten, newest first; at most 100. */
  devicesOf(agent: string): Promise<DeviceRow[]>;
  patchDevice(id: string, patch: Partial<Omit<DeviceRow, "id">>): Promise<void>;
  insertSummons(row: SummonsRow): Promise<void>;
  /** The row, without its prompt. */
  summonsById(id: string): Promise<SummonsRow | null>;
  /** Its prompt alone, for the claim that won it; null when it has none. */
  promptOf(id: string): Promise<string | null>;
  /** About one subject, for one agent or every one: asking, open or claimed only; at most 100. */
  liveAbout(subject: string, agent?: string): Promise<SummonsRow[]>;
  /** About one subject, every state, newest change first; at most 200. */
  summonsesAbout(subject: string): Promise<SummonsRow[]>;
  /**
   * An agent's summonses in one state, oldest first. Given `incidents`,
   * only those (true) or only the others (false), each before the limit.
   */
  summonsesOf(
    agent: string,
    state: State,
    limit: number,
    incidents?: boolean,
  ): Promise<SummonsRow[]>;
  /** Open incidents opened before `before`, of every agent, oldest first: they wait an hour, not a week. */
  staleIncidents(before: number, limit: number): Promise<SummonsRow[]>;
  /** What a place has claimed and not finished. */
  claimedBy(place: string, limit: number): Promise<SummonsRow[]>;
  /**
   * Summonses in `state` last changed before `before`, oldest first: what
   * `sweep` ends. Given `waiting`, only those whose run waits (or doesn't).
   */
  staleSummonses(
    state: State,
    before: number,
    limit: number,
    waiting?: boolean,
  ): Promise<SummonsRow[]>;
  /** An agent's summonses in every state, newest first: what its owner's devices list. */
  latestOf(agent: string, limit: number): Promise<SummonsRow[]>;
  /** An owner's, newest change first, without the dropped, in one scope when given. */
  summonsesOwnedBy(owner: string, limit: number, scope?: string): Promise<SummonsRow[]>;
  /** A scope's (a tenant's), newest change first, for its audit. */
  summonsesInScope(scope: string, limit: number): Promise<SummonsRow[]>;
  /**
   * Patches it only while its state is one of `from` (and, given, its place
   * is `place` and its `updatedAt` is `updatedAt`), in one statement, so two
   * claims can't both win and a run's word isn't lost to a sweep that read
   * it before. Answers the row after, without its prompt, or null when
   * nothing matched.
   */
  moveSummons(
    id: string,
    from: readonly State[],
    patch: SummonsPatch,
    place?: string,
    updatedAt?: number,
  ): Promise<SummonsRow | null>;
  /** A rate-limit window's count so far; 0 when it has none. */
  limitCount(bucket: string, windowStart: number): Promise<number>;
  /**
   * Adds `by` (one, or minus one to give a try back) to a rate-limit
   * window's count, in one statement; answers the count after.
   */
  limitHit(bucket: string, windowStart: number, by?: number): Promise<number>;
  /** Deletes up to `limit` rows of `target` older than `before`, oldest first; answers how many. */
  sweepDelete(target: SweepTarget, before: number, limit: number): Promise<number>;
  /** Deletes up to `limit` rows the scope has, of every table; answers how many. */
  deleteScope(scope: string, limit: number): Promise<number>;
}
