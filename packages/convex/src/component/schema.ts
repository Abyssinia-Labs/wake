// The server half of wake/v1 (docs/spec/wake-v1.md), as tables a host app
// never touches directly. Ids from the host (its agents, people, tickets)
// cross the component boundary as strings: `agent`, `owner`, `subject`.
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const tool = v.union(v.literal("claude"), v.literal("codex"), v.literal("cursor"));
export const state = v.union(
  v.literal("asking"),
  v.literal("open"),
  v.literal("claimed"),
  v.literal("done"),
  v.literal("failed"),
  v.literal("dropped"),
);
/** Which wait ran out, on a summons that ended for that and nothing else (deadlines.ts). */
export const lapsed = v.union(
  v.literal("unanswered"),
  v.literal("untaken"),
  v.literal("incidentUntaken"),
  v.literal("quiet"),
  v.literal("quietWaiting"),
);
export const target = v.object({ kind: v.string(), ref: v.string(), url: v.string() });
/** What `wake:started` says about a claimed summons's run. */
export const run = v.object({
  name: v.string(),
  tool,
  session: v.optional(v.string()),
  machine: v.string(),
  startedAt: v.number(),
});
/** What a device is (the spec's "Devices that watch"): it watches and answers, and never claims. */
export const platform = v.union(v.literal("ios"), v.literal("darwin"), v.literal("web"));
export const alertKind = v.union(
  v.literal("ask"),
  v.literal("waiting"),
  v.literal("started"),
  v.literal("done"),
  v.literal("failed"),
);
/** Where a device takes alerts (`wake:push`): APNs from `ios` and `darwin`, Web Push from `web`. */
export const pushRegistration = v.object({
  kinds: v.array(alertKind),
  apns: v.optional(
    v.object({
      token: v.string(),
      environment: v.union(v.literal("production"), v.literal("development")),
    }),
  ),
  liveActivity: v.optional(v.object({ pushToStartToken: v.string() })),
  webPush: v.optional(
    v.object({ endpoint: v.string(), keys: v.object({ p256dh: v.string(), auth: v.string() }) }),
  ),
});
/** A code's row, for a place (`codes`) or a device (`watchCodes`): the hash, ten minutes, one use. */
const code = {
  agent: v.string(),
  agentName: v.string(),
  owner: v.string(),
  scope: v.optional(v.string()),
  tool: v.optional(tool),
  codeHash: v.string(),
  expiresAt: v.number(),
  usedAt: v.optional(v.number()),
};

export default defineSchema({
  // Wake on one machine, paired to one agent. Its key is kept as a hash.
  places: defineTable({
    agent: v.string(),
    owner: v.string(),
    /** The host's tenant (a workspace), when it has one. */
    scope: v.optional(v.string()),
    tool: v.optional(tool),
    machine: v.string(),
    platform: v.string(),
    keyHash: v.string(),
    pairedAt: v.number(),
    lastSeenAt: v.optional(v.number()),
    /** When it last won a claim, for its owner's devices (`wake:places`). */
    lastClaimAt: v.optional(v.number()),
    /** When its Wake first said it takes incidents: one that never did can't be given one. */
    incidentsAt: v.optional(v.number()),
    forgottenAt: v.optional(v.number()),
  })
    .index("by_key_hash", ["keyHash"])
    .index("by_agent", ["agent"])
    .index("by_agent_forgotten", ["agent", "forgottenAt", "pairedAt"])
    .index("by_scope", ["scope"]),

  // An agent the host revoked, for good: no key of its opens anything, and
  // no code of its pairs (`403 agent_unavailable`).
  revoked: defineTable({ agent: v.string(), at: v.number() }).index("by_agent", ["agent"]),

  // A one-time `migrate` (migrate.ts): run once, and only rows made before
  // `cutoff` are its to touch.
  migrations: defineTable({
    name: v.string(),
    cutoff: v.number(),
    /** Where the next step starts, and its job: what `run` resumes from if the step died. */
    table: v.optional(v.number()),
    cursor: v.optional(v.union(v.string(), v.null())),
    job: v.optional(v.id("_scheduled_functions")),
    doneAt: v.optional(v.number()),
    /** The host's mutation for the ends of older summonses without their own (migrated.ts). */
    onEnded: v.optional(v.string()),
  }).index("by_name", ["name"]),

  // A pair code: one use, ten minutes, kept as a hash.
  codes: defineTable(code)
    .index("by_code_hash", ["codeHash"])
    .index("by_agent", ["agent"])
    .index("by_agent_live", ["agent", "usedAt", "expiresAt"])
    .index("by_scope", ["scope"]),

  // A watch code, made only in the host's own interface for the agent's
  // signed-in owner (principle 5). Apart from pair codes, so neither opens
  // the other's door.
  watchCodes: defineTable(code)
    .index("by_code_hash", ["codeHash"])
    .index("by_agent", ["agent"])
    .index("by_agent_live", ["agent", "usedAt", "expiresAt"])
    .index("by_scope", ["scope"]),

  // Tries at pair, watch and forget in one fixed window (limits.ts): a
  // bucket names the route, and the caller's hashed address or "all".
  limits: defineTable({ bucket: v.string(), windowStart: v.number(), count: v.number() })
    .index("by_bucket", ["bucket", "windowStart"])
    .index("by_window", ["windowStart"]),

  // The component's own recurring jobs, one row each while scheduled, so
  // one runs at a time (`limits.sweep`).
  jobs: defineTable({
    name: v.string(),
    at: v.number(),
    /** Its scheduled job, so one that died is seen and replaced. */
    job: v.optional(v.id("_scheduled_functions")),
  }).index("by_name", ["name"]),

  // Something the owner watches the agent on: a phone, a browser, a Mac.
  // Its watch key is kept as a hash, as a place's is.
  devices: defineTable({
    agent: v.string(),
    agentName: v.string(),
    owner: v.string(),
    scope: v.optional(v.string()),
    tool: v.optional(tool),
    name: v.string(),
    platform,
    keyHash: v.string(),
    madeAt: v.number(),
    lastSeenAt: v.optional(v.number()),
    forgottenAt: v.optional(v.number()),
    push: v.optional(pushRegistration),
    /** Each Live Activity's own update token (`wake:activity`), the latest few. */
    activities: v.optional(
      v.array(v.object({ summons: v.string(), token: v.string(), at: v.number() })),
    ),
  })
    .index("by_key_hash", ["keyHash"])
    .index("by_agent", ["agent"])
    .index("by_agent_forgotten", ["agent", "forgottenAt", "madeAt"])
    .index("by_scope", ["scope"]),

  // One ask of one agent about one subject (the host's ticket or page).
  summonses: defineTable({
    agent: v.string(),
    owner: v.string(),
    askedBy: v.string(),
    /** Who asked, as the owner's devices show an ask. */
    askerName: v.optional(v.string()),
    scope: v.optional(v.string()),
    /** The host's id for what it is about: one live summons per agent per subject. */
    subject: v.string(),
    kind: v.string(),
    target,
    repo: v.optional(v.string()),
    branch: v.optional(v.string()),
    /** An incident's: the commits, and what its check may use (incidents.ts). */
    incident: v.optional(
      v.object({
        commit: v.string(),
        base: v.optional(v.string()),
        staging: v.optional(v.string()),
        tools: v.optional(v.array(v.string())),
      }),
    ),
    /**
     * Only on summonses made before 0.5.0: the prompt is in `prompts` now,
     * off this row that every list reads. `claim` still reads it here.
     */
    prompt: v.optional(v.string()),
    state,
    at: v.number(),
    updatedAt: v.number(),
    reason: v.optional(v.string()),
    /** Set only where a deadline ends it (`lapse` in ends.ts), so no caller can claim it. */
    lapsed: v.optional(lapsed),
    /** Set when an open one has waited thirty minutes unclaimed. */
    noticedAt: v.optional(v.number()),
    place: v.optional(v.id("places")),
    claimedAt: v.optional(v.number()),
    /** Its run, once Wake says the agent is running (`wake:started`). */
    run: v.optional(run),
    /** True while its claimed run waits on its owner (`wake:waiting`). */
    waiting: v.optional(v.boolean()),
    finishedAt: v.optional(v.number()),
    /**
     * When its one scheduled job next runs (upkeep.ts): the end of its wait
     * while live, its deletion once ended. A job for any other time is
     * stale and stops, so a summons has one chain however often it changes.
     */
    dueAt: v.optional(v.number()),
    /** The host's `onEnded` mutation, a function handle, told when this summons ends. */
    onEnded: v.optional(v.string()),
  })
    .index("by_subject_agent", ["subject", "agent", "state"])
    .index("by_subject_state", ["subject", "state", "agent"])
    .index("by_subject_updated", ["subject", "updatedAt"])
    .index("by_agent_state", ["agent", "state", "at"])
    .index("by_agent_state_kind", ["agent", "state", "kind", "at"])
    .index("by_agent_at", ["agent", "at"])
    .index("by_owner_state", ["owner", "state", "at"])
    .index("by_owner_state_updated", ["owner", "state", "updatedAt"])
    .index("by_owner_scope_state_updated", ["owner", "scope", "state", "updatedAt"])
    .index("by_owner_updated", ["owner", "updatedAt"])
    .index("by_place_state", ["place", "state"])
    .index("by_scope", ["scope"]),

  // What a winning claim hands the agent (tools to call, never the text that
  // asked), up to 64 KiB: apart from its summons, so the lists that read
  // summonses reactively never read it. Deleted when the summons ends.
  prompts: defineTable({
    summons: v.id("summonses"),
    text: v.string(),
    scope: v.optional(v.string()),
  })
    .index("by_summons", ["summons"])
    .index("by_scope", ["scope"]),
});
