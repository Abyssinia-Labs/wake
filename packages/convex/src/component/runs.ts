// What a person's agents were asked and did, newest first, across every
// subject: for a host's own "runs" list (a top bar, later a phone), where a
// run's name, state and session sit outside the comment that asked.
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel.js";
import { query } from "./_generated/server.js";
import { summonsView, viewOf } from "./views.js";

const MOST = 50;
/** Every state but dropped: nothing ran. Each is its own indexed read, newest first. */
const LISTED = ["asking", "open", "claimed", "done", "failed"] as const;

/**
 * The owner's latest summonses, newest change first, at most `limit` (50),
 * in one scope when given. Dropped ones are left out: nothing ran. It reads
 * at most `limit` rows a state through an index by owner, scope and state,
 * so dropped summonses and other scopes cost nothing. The host checks the
 * caller is `owner` first.
 */
export const forOwner = query({
  args: { owner: v.string(), scope: v.optional(v.string()), limit: v.optional(v.number()) },
  returns: v.array(summonsView),
  handler: async (ctx, args) => {
    const limit = Math.max(1, Math.min(args.limit ?? 20, MOST));
    const rows: Doc<"summonses">[] = [];
    for (const state of LISTED) {
      const scope = args.scope;
      const found =
        scope === undefined
          ? await ctx.db
              .query("summonses")
              .withIndex("by_owner_state_updated", (q) =>
                q.eq("owner", args.owner).eq("state", state),
              )
              .order("desc")
              .take(limit)
          : await ctx.db
              .query("summonses")
              .withIndex("by_owner_scope_state_updated", (q) =>
                q.eq("owner", args.owner).eq("scope", scope).eq("state", state),
              )
              .order("desc")
              .take(limit);
      rows.push(...found);
    }
    return rows
      .sort((a, b) => b.updatedAt - a.updatedAt || b._creationTime - a._creationTime)
      .slice(0, limit)
      .map(viewOf);
  },
});
