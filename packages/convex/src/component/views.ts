// A summons as the host reads it back: the same shape from `forSubject`
// (where it was made) and `runs.forOwner` (what a person's agents did).
import { type Infer, type VString, v } from "convex/values";
import type { Doc } from "./_generated/dataModel.js";
import type { Lapse } from "./deadlines.js";
import { run, state, target } from "./schema.js";

/**
 * Which wait ran out, as a host reads it. A later release may know more, so
 * read one you don't know as "ended by itself". Any text passes, so that such
 * a release can't make a host's `onEnded` throw.
 */
export type Lapsed = Lapse | (string & {});
const lapsed = v.string() as VString<Lapsed>;

export const summonsView = v.object({
  id: v.string(),
  agent: v.string(),
  owner: v.string(),
  askedBy: v.string(),
  scope: v.optional(v.string()),
  subject: v.string(),
  kind: v.string(),
  target,
  state,
  at: v.number(),
  updatedAt: v.number(),
  reason: v.optional(v.string()),
  /** Which wait ran out, when that ended it; else absent. */
  lapsed: v.optional(lapsed),
  unclaimed: v.boolean(),
  /** Its run once Wake said it started. `session` is the owner's to see. */
  run: v.optional(run),
  /** True while its run waits on its owner (`wake:waiting`). */
  waiting: v.optional(v.boolean()),
});

/** Where a summons's run works, as Wake and a device read it: a branch, and an incident's commit. */
export function whereOf(row: Pick<Doc<"summonses">, "repo" | "branch" | "incident">): {
  repo?: string;
  branch?: string;
  commit?: string;
} {
  if (!row.repo || !(row.branch || row.incident)) return {};
  return {
    repo: row.repo,
    ...(row.branch ? { branch: row.branch } : {}),
    ...(row.incident ? { commit: row.incident.commit } : {}),
  };
}

export function viewOf(row: Doc<"summonses">) {
  return {
    id: row._id,
    agent: row.agent,
    owner: row.owner,
    askedBy: row.askedBy,
    ...(row.scope === undefined ? {} : { scope: row.scope }),
    subject: row.subject,
    kind: row.kind,
    target: row.target,
    state: row.state,
    at: row.at,
    updatedAt: row.updatedAt,
    ...(row.reason === undefined ? {} : { reason: row.reason }),
    ...(row.lapsed === undefined ? {} : { lapsed: row.lapsed }),
    unclaimed: row.state === "open" && row.noticedAt !== undefined,
    ...(row.run === undefined ? {} : { run: row.run }),
    ...(row.state === "claimed" && row.waiting ? { waiting: true } : {}),
  };
}

/**
 * What the host's `onEnded` mutation takes: the summons that ended, its
 * subject and agent, how it ended and why. `lapsed` is there only when a
 * wait ran out: Wake's own clock sets it, and no `settle` or `finish` can.
 * Use it as the mutation's args.
 */
export const endedArgs = {
  id: v.string(),
  subject: v.string(),
  agent: v.string(),
  state: v.union(v.literal("done"), v.literal("failed"), v.literal("dropped")),
  reason: v.optional(v.string()),
  lapsed: v.optional(lapsed),
};
const ended = v.object(endedArgs);
export type EndedSummons = Infer<typeof ended>;

const proofSide = v.object({
  commit: v.string(),
  result: v.union(v.literal("passed"), v.literal("failed")),
  output: v.optional(v.string()),
});
/** A proof as a host may keep it in a table of its own. */
export const proofFields = {
  what: v.literal("test"),
  name: v.string(),
  detail: v.optional(v.string()),
  earlier: v.object({
    files: v.array(
      v.object({ path: v.string(), how: v.union(v.literal("changed"), v.literal("removed")) }),
    ),
    more: v.number(),
  }),
  before: proofSide,
  after: proofSide,
};
const requestSide = v.object({
  commit: v.string(),
  status: v.number(),
  output: v.optional(v.string()),
});
/** The same of what came back from staging. */
export const requestProofFields = {
  what: v.literal("request"),
  name: v.string(),
  detail: v.optional(v.string()),
  before: v.optional(requestSide),
  after: requestSide,
};
const pictureSide = v.object({ commit: v.string(), picture: v.string() });
/** And of the page it photographed there; `picture` is the id you gave it. */
export const pictureProofFields = {
  what: v.literal("picture"),
  name: v.string(),
  detail: v.optional(v.string()),
  before: v.optional(pictureSide),
  after: pictureSide,
};
