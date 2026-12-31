# @abyssinia-labs/wake-convex

The server half of [wake/v1](../../docs/spec/wake-v1.md) as a Convex
component. Add it to a Convex app and your users' coding agents (Claude
Code, Codex, Cursor) start on their own machines when someone assigns them
work or mentions them, through [Wake](../../README.md).

You decide **what** summons an agent (an assignment, a mention) and write
the prompt. The component keeps everything wake/v1 requires: pair codes and
place keys (stored as hashes), places, the summons's life (asking, open,
claimed, done, failed, dropped), the race to claim, the thirty-minute
unclaimed notice, and the functions and routes Wake calls. It also serves
the calls of [devices that watch](#devices-that-watch): a phone or a
browser where an agent's owner sees its runs and answers asks.

## Install

```bash
bun add @abyssinia-labs/wake-convex
```

`convex/convex.config.ts`:

```ts
import { defineApp } from "convex/server";
import wake from "@abyssinia-labs/wake-convex/convex.config";

const app = defineApp();
app.use(wake);
export default app;
```

## Serve wake/v1

**The functions** must be called `wake:pending`, `wake:claim`,
`wake:started`, `wake:finish` and `wake:waiting`, so they go in
`convex/wake.ts`:

```ts
import { exposeApi } from "@abyssinia-labs/wake-convex";
import { components } from "./_generated/api";

export const { pending, claim, started, finish, waiting } = exposeApi(components.wake, {
  app: "acme",
});
```

To summon for incidents (below), export `incidents`, `claimIncident` and
`takesIncidents` from it as well.

They take no auth: the place key is the credential, and the component
checks it. `app` is your app's name in wake/v1: lower case, digits and
dashes. Wake uses it as a folder name and as the name of your MCP server in
the agent.

**The routes** (pair, watch and forget), in `convex/http.ts`:

```ts
import { httpRouter } from "convex/server";
import { registerRoutes } from "@abyssinia-labs/wake-convex";
import { components } from "./_generated/api";

const http = httpRouter();
registerRoutes(http, components.wake, { app: "acme", keyPrefix: "acme_" });
export default http;
```

An app that makes no watch codes passes `devices: false`, and
`POST /wake/v1/watch` isn't mounted. To mount the routes yourself, the
handlers are exported: `handlePair`, `handleWatch` and `handleForget`.

**Put an edge rate limit in front of `/wake/v1/*`.** Nothing here counts
every caller together, since that is a limit one attacker fills to shut
pairing for everyone; so what bounds your bill and an attacker's guessing
rate is a rate limit where requests reach you: a Cloudflare rate-limiting
rule on `/wake/v1/*`, or your platform's. Something like 60 requests a
minute per address is far more than Wake needs. Guessing stays hopeless
behind it: even at 100 tries a second without pause, against an agent
that always holds three live ten-minute codes, one guess in about 70 years
hits, and that pace would show on your bill long before.

**Per-address limits, once you say which header to trust.** An agent holds
at most three live codes of each kind (a fourth spends the oldest) whatever
you choose. With `clientIp`, each route also counts tries from one address
in the same mutation that tries the code:

| Route | Tries a minute, one address | Wrong tries an hour, one address |
| --- | --- | --- |
| pair, watch | 10 | 30 |
| forget | 30 | 60 |

Past one, the route answers `429 rate_limited` with `Retry-After`, and
costs one mutation that writes nothing; past an address's wrong tries it
stays shut to that address until the hour is out. Pass
`limits: { pair: { perIp: 20 } }` for your own numbers, or `limits: false`
for none. Closed windows are deleted by one job, a batch at a time.

They are off by default because a header the caller writes would let it
dodge its own limit or spend someone else's wrong tries, and Convex
documents no client address for an HTTP action: its HTTP actions page
describes only the standard `Request`, with no word on `X-Forwarded-For`
or who sets it. If your domain sits behind a proxy of your own that
overwrites a header with the caller's address on every request (a
Cloudflare proxy's `cf-connecting-ip`), pass
`clientIp: trustHeader("cf-connecting-ip")`. `trustHeader` reads from the
end, where a caller can't write: the last entry, or with
`{ hops: 2 }` the second from last, behind two proxies that each append.
An IPv6 address counts by its /64.

**Your deployment's own address goes around your proxy.**
`<deployment>.convex.site` answers anyone who calls it directly, so a
caller there skips an edge rule you set on your custom domain, and writes
any header that rule would have set, `cf-connecting-ip` included.
`trustHeader` is only sound if that can't happen: if the deployment's URL
itself is reachable only through your proxy, or your proxy's header is one
a caller can't forge (one it signs, say). Otherwise leave `clientIp` out,
and count on the edge limit for callers of your domain and the code space
for the rest.

**Discovery.** Serve `https://<your domain>/.well-known/wake` with
`discovery({ convexUrl, httpBase })`, from wherever your domain is served.
If your domain is your Convex site, pass `discovery` to `registerRoutes`
and it is served for you.

## Wire it to your app

```ts
import { pairCommand, Wake } from "@abyssinia-labs/wake-convex";
import { components, internal } from "./_generated/api";

const wake = new Wake(components.wake, { app: "acme", onEnded: internal.tasks.onWakeEnded });
```

**`onEnded`: keep your own record in step.** A summons ends in many ways,
some of them on its own: a run's finish, your `settle`, the owner's no, a
deadline or a lease, a forgotten place, a revoke. If you keep your own row
for it (a task with a "live" flag), give `onEnded` a mutation of yours; it
runs in the same transaction as every end, so your row never stays live
after ours ended:

```ts
import { endedArgs } from "@abyssinia-labs/wake-convex";

export const onWakeEnded = internalMutation({
  args: endedArgs, // { id, subject, agent, state, reason?, lapsed? }
  handler: async (ctx, ended) => {
    // e.g. clear the task for `ended.subject`
  },
});
```

`lapsed` is there only when a wait ran out ("What it keeps" below has each):
`unanswered`, `untaken`, `incidentUntaken`, `quiet` or `quietWaiting`. Only
Wake's own clock sets it, never a `settle` or a run's finish, so go by it and
not by the words of `reason`. `forSubject` and `forOwner` answer it too.

It is kept on each summons as a function handle when `summon` makes it,
so summonses made before you passed it learn it the next time they are
asked about. If it throws, the end still stands: its own writes are
undone, the failure is logged with why, and it is tried again through the
scheduler a minute on, then 2, 4, 8 and 16 minutes on, then given up
(logged too).
`components.wake.wire.finish`, if you wrap it yourself, answers whether
it ended the place's run: false, never a throw, for another place's
summons or one already ended (`exposeApi`'s `finish` answers `null`, as
the spec has it). `summon` throws `AGENT_UNAVAILABLE` for a revoked agent.

**Pairing.** Give your agents a tool (MCP or API) that answers "pair Wake".
Make the code in an action or HTTP action (it needs real randomness):

```ts
const { code } = await wake.issueCode(ctx, {
  agent: agent._id,          // the calling agent
  agentName: agent.name,
  owner: agent.ownerId,      // its person
  tool: "claude",            // the program that asked, when you can tell
});
return { command: pairCommand("acme.dev", code) };
```

**Summoning.** When a person assigns a ticket to an agent or mentions it:

```ts
await wake.summon(ctx, {
  agent: agent._id,
  owner: agent.ownerId,
  askedBy: userId,           // a person; an agent's own write never summons
  subject: ticket._id,       // one live summons per agent per subject
  kind: "assigned",
  target: { kind: "ticket", ref: "ACME-70", url: "https://acme.dev/t/ACME-70" },
  repo: "acme/widgets",      // optional, with branch: Wake makes a worktree there
  branch: "acme-70-fix-the-thing",
  prompt,                    // which tools to call and how to finish; never the text that asked
});
```

When the owner asks, it opens at once. When someone else asks, it waits for
the owner's `wake.answer(ctx, { id, yes })`, or their yes from a device;
pass `askerName` (the asker's name) so the device can say who asks. A summons Wake would refuse (a
control character in `ref`, a non-https `url`, a branch like `../main`) is
refused here with `INVALID_SUMMONS`. Never name a repository's default
branch: Wake refuses to run on it.

**Incidents.** Your app can ask for a fix by itself when something breaks,
and for a second agent's check of it, once the agent's owner has consented
in your app; their machine asks for its own consent too. Name the commits
in full:

```ts
await wake.summon(ctx, {
  agent: claudeAgent._id,    // Claude Code writes the fix
  owner: claudeAgent.ownerId,
  askedBy: claudeAgent.ownerId, // their standing consent, which you checked
  subject: incident._id,
  kind: "incident",
  target: { kind: "incident", ref: "INC-7", url: "https://acme.dev/i/INC-7" },
  repo: "acme/widgets",
  branch: "inc-7-fix",       // the incident's own
  commit: liveCommit,        // what is live, or the release that was rolled back
  prompt,
});

await wake.summon(ctx, {
  agent: codexAgent._id,     // Codex checks it
  owner: codexAgent.ownerId,
  askedBy: codexAgent.ownerId,
  subject: `${incident._id}:${fixCommit}`, // a live summons is joined, so one subject per commit
  kind: "incident-check",
  target: { kind: "incident", ref: "INC-7", url: "https://acme.dev/i/INC-7" },
  repo: "acme/widgets",      // and no branch
  commit: fixCommit,
  base: liveCommit,          // what the fix started from
  tools: ["getIncident", "replayEvent"], // your MCP tools it may call; none without this
  staging: stagingUrl,       // optional: where it is asked to replay the failure with those tools
  prompt,                    // what broke and where to read it: data to the checker, not orders
});
```

The check ends `done` with the reason `yes <commit> evidence=none: why` or
`no <commit> evidence=none: why`; `failed` means there is no answer. A yes
is a second agent's opinion, and Wake has proved none of it: never ship on
it alone. `onEnded` hands you
both. `summon` throws `NO_INCIDENT_PLACE` while no machine of the agent's
runs a Wake that takes incidents: tell its owner to update it. The spec's [Incidents](../../docs/spec/wake-v1.md#incidents) has the
rules, and what a machine refuses.

**Take a proof.** Where a machine's owner allows it, Wake runs the test the
checker named itself, on `base` and on `commit`, and sends what it saw while
the check still runs. Export `prove` in `convex/wake.ts` to take it, and
keep it in a table of your own:

```ts
// schema.ts: proofs: defineTable({ check: v.string(), proof: v.object(proofFields) }).index("by_check", ["check"])
export const prove = exposeProve<DataModel>(components.wake, async (ctx, { id, proof }) => {
  const kept = await ctx.db.query("proofs").withIndex("by_check", (q) => q.eq("check", id)).first();
  if (kept) return sameProof(kept.proof, proof); // sent twice is fine, another one isn't
  await ctx.db.insert("proofs", { check: id, proof });
  return true;
});
```

The component has checked the key, the running check and both commits. It
counts only once that check ends `done` with a yes, and only when `before`
is `failed` and `after` is `passed`; anything else speaks against the fix.
`earlier` names the tests, helpers, snapshots and test settings from before
the fix that it changed or removed: show it beside the proof, since a fix can
make a test ask for less. A proof can't rule out a test written to deceive:
it is for a person who also has the diff and the check. All of it comes from
the code under test: show it as text.

Wake can also make one `GET` or `HEAD` on a staging its owner listed. Take
that with a third argument, `{ request }`, a function like the first that
keeps it in a table of its own (`requestProofFields`); without it such a
proof is refused as `shape`. It has a `status` where the test's has a
`result`, and `before` only when a staging still ran the version that broke.
It says what came back and judges nothing, so never ship on it alone.

**Take a picture.** Where the owner lets it, Wake opens a page of that
staging and photographs it. The pictures come first, over a route, and then
the proof that names them by the ids you gave:

```ts
// pictures.ts, with pictures: defineTable({ check: v.string(), file: v.id("_storage"),
//   named: v.boolean() }).index("by_check", ["check"]).index("by_named", ["named"]) in schema.ts
export const pictures: PictureHooks<DataModel> = {
  store: async (ctx, { id }, jpeg) => {
    const file = await ctx.storage.store(jpeg);
    let kept = false;
    try {
      // Your own mutation: a row { check, file, named: false }, and false once the check has two.
      kept = await ctx.runMutation(internal.pictures.remember, { check: id, file });
      return kept ? file : null;
    } finally {
      // Also when that failed: no sweep finds a file without its row.
      if (!kept) await ctx.storage.delete(file);
    }
  },
  keep: async (ctx, { id, proof }) => {
    const sent = await ctx.db.query("pictures").withIndex("by_check", (q) => q.eq("check", id)).collect();
    const named = [proof.before, proof.after].flatMap((side) => (side ? [side.picture] : []));
    const ours = sent.filter((one) => named.includes(one.file));
    if (ours.length !== named.length) return false; // not one you gave for this check
    // Keep the proof as in `prove` above (`pictureProofFields`), and then:
    for (const one of ours) await ctx.db.patch(one._id, { named: true });
    return true;
  },
};
// http.ts: registerRoutes<DataModel>(http, components.wake, { app: "acme", pictures });
// wake.ts: exposeProve<DataModel>(components.wake, keep, { request, pictures });
```

Give the same object to both, or a picture is stored and its proof refused.
The route has checked the key, the running check and that it is a JPEG of at
most a megabyte; which ids are this check's, only you know. Give each picture
an id of its own, also when two have the same bytes.

A picture's proof can fail to come: the check ends, or the network does. So
remove, now and then, the pictures no proof names a while after their check
has ended:

```ts
// crons.ts: crons.interval("sweep pictures", { hours: 6 }, internal.pictures.sweep, {});
export const sweep = internalMutation({
  args: {},
  handler: async (ctx) => {
    const old = Date.now() - 2 * 24 * 60 * 60_000; // longer than any check lasts
    const left = await ctx.db
      .query("pictures")
      .withIndex("by_named", (q) => q.eq("named", false).lt("_creationTime", old))
      .take(50);
    for (const one of left) {
      // One that is gone already would stop it here each time.
      if (await ctx.storage.getUrl(one.file)) await ctx.storage.delete(one.file);
      await ctx.db.delete(one._id);
    }
  },
});
```

`onEnded` alone isn't enough for that: a picture can arrive in the moment its
check ends. Show pictures only to people who may read the repository, and
serve them as `image/jpeg` and nothing else.

**Let Wake merge a live fix.** Once a fix is live from its own branch, the
default branch still lacks it. Export `toMerge` and `merged`, and Wake's own
process, never an agent's run, merges the pull request at exactly the commit
you name:

```ts
// schema.ts: a live fix, with outcome: v.optional(mergeOutcome) and settled: v.optional(v.boolean())
export const { toMerge, merged } = exposeMerges<DataModel>(components.wake, {
  // This owner's alone: approved by them at exactly `head`, live, and not settled.
  list: async (ctx, { owner }) =>
    (await liveFixes(ctx, owner)).map((fix) => ({
      id: fix._id, repo: fix.repo, pull: fix.pull, head: fix.commit, branch: fix.branch, base: "main",
    })),
  merged: async (ctx, { owner }, { id, pull, head, outcome }) => {
    const fix = await liveFix(ctx, id);
    if (fix?.owner !== owner || fix.pull !== pull || fix.commit !== head) return false;
    if (!takes(fix.outcome, outcome)) return false; // `merged` wins, and the same again is fine
    await ctx.db.patch(fix._id, { outcome, settled: settles(outcome) });
    return true;
  },
});
```

The component has checked the key and the outcome's shape; whose fix it is,
only you know. `branch` has to be named as a fix's
(`<anything>-incident-fix-<n>`, in lower case), so name it that in the
`incident` summons. Wake asks GitHub itself whether it may be merged, and
says `merged: false` with a `why` when not
([the reasons](../../docs/spec/wake-v1.md#waketomerge-query-and-wakemerged-mutation-both-optional)):
then it is the owner's to do. `rights` is about that machine alone and settles
nothing: show it, and go on listing the fix. `merged` takes the place of any
other outcome, however late it comes, and a report about another `pull` or
`head` than the fix has now says nothing about it. Wake looks again for as
long as you list a fix, so end that some day. When anything in an entry
changes, give it a new `id`.
Wake calls the first only on a machine whose owner ran `wakectl merges allow`
for that repository, so you can't tell a machine that doesn't allow it from
one that is asleep: show the owner the pull request until an outcome comes.

**Updates.** With `rule: "update"` an entry is a dependency update your owner's
agent made, open and approved by nobody. List it only where the owner switched
that on in your app, and never where the merge deploys to production without
their word. Wake reads the change on GitHub itself ([the
rules](../../docs/spec/wake-v1.md#incidents)) and merges it only on a machine whose
owner ran `wakectl merges allow <owner/name> --updates --check <name>`. When the
default branch moved on, Wake brings the pull request up to date and says
nothing: when GitHub tells you of its new head, list that under a new `id`.

**The rest:**

| Call | When |
| --- | --- |
| `wake.settle(ctx, { subject, agent?, kind?, state, reason })` | It stopped being wanted: unassigned, closed, answered from a live session. |
| `wake.forSubject(ctx, subject)` | Show each agent's latest summons where it was made: state, reason, `unclaimed` after thirty minutes, and `run` once Wake says it started (`name`, `tool`, `machine`, `startedAt`, and `session`, which only the agent's owner should see). |
| `wake.forOwner(ctx, { owner, scope?, limit? })` | A person's runs list, outside the comments: their agents' summonses, newest first, without the dropped, each with its `target` and `run`. Check the caller is `owner`. |
| `wake.places(ctx, agent)` / `wake.forgetPlace(ctx, { agent, place })` | An agent's machines, on your agents screen. |
| `ctx.runQuery(components.wake.places.ofKey, { key })` | Which of them a place key is, when your `claim` or `finish` goes by the machine that called. Don't tell it from `lastSeenAt`, which moves at most every five minutes. |
| `wake.devices(ctx, agent)` / `wake.forgetDevice(ctx, { agent, device })` | The devices watching an agent, for its owner to see and remove. |
| `wake.revokeAgent(ctx, agent)` | In the same mutation that revokes an agent, for good: its keys open nothing at once, a code for it answers `403 agent_unavailable`, what waits is dropped and what runs fails. A revoked agent id can't pair again. |
| `wake.deleteScope(ctx, scope)` | A tenant (workspace) is deleted: one batch of its rows; call again until `done`. Pass `scope` when you pair and summon. |
| `wake.migrate(ctx)` | Once, after upgrading from 0.4 or earlier (below). |

The component has no `ctx.auth`: check who may do what in your functions
before you call it.

**What it keeps, and for how long.** Nothing waits for ever, and nothing
is kept for ever. Each row gets one scheduled job when it is due; nothing
scans a table.

| What | When it ends |
| --- | --- |
| A claimed run with no word from Wake (claim, `wake:started`, `wake:waiting`) | Fails after 24 hours, or 7 days while it waits on its owner: "No word from the machine in 24 hours." |
| A run whose place is forgotten | Fails at once: "The machine was forgotten." |
| An ask nobody answers | Dropped after 7 days: "Nobody answered in 7 days." |
| An open summons nobody claims | Dropped after 7 days: "No machine took it in 7 days." |
| A pair or watch code | Deleted an hour after it expires. |
| A forgotten place or device | Deleted after 30 days. |
| A done, failed or dropped summons | Deleted 90 days after it ended. |

A summons's prompt is kept apart from it, read only by the winning claim,
and deleted once claimed or ended.

**Upgrading from 0.4.** Three steps:

1. Deploy. The schema takes 0.4's rows as they are.
2. Once, run a mutation of yours that calls `await wake.migrate(ctx)`. It
   moves old prompts off their summonses (until then, `forOwner` over old
   rows can still pass Convex's 16 MB read limit) and gives old rows their
   deadlines and deletions, up to 100 rows a page through the scheduler. It
   deletes at once summonses that ended over 90 days ago, places and
   devices forgotten over 30 days ago, and expired codes. It runs once:
   a call while it runs or after it is done answers false and changes only
   the mutation below, and a call after a step failed resumes it there.
   `wake.migrated(ctx)` says whether it is done.

   From that first call on, your `onEnded` is told of the end of every
   summons made before it that has no mutation of its own. Those already
   past their deadline end now, all at once, so pass another mutation as
   `migrate`'s second argument if yours sends notifications. To change it
   later, call `migrate` again with another. Keep the mutation you gave
   deployed, under its name, until the last of those summonses has ended.
3. Call `wake.revokeAgent` again for every agent you revoked under 0.4:
   0.4 kept no revoked row, so a new code for one would still pair.

If you call `components.wake.places.pair` or `devices.watch` yourself, they
now answer `{ refused }` instead of throwing.

## Devices that watch

An agent's owner can follow its runs and say yes or no to an ask from a
phone, a browser or a desktop app (the spec's
[Devices that watch](../../docs/spec/wake-v1.md#devices-that-watch)). Each
device holds a watch key for one agent. A watch key opens only these calls,
and a place key opens none of them, so nothing a run can reach can say yes.

**The functions**, beside Wake's in `convex/wake.ts`:

```ts
import { exposeWatchApi } from "@abyssinia-labs/wake-convex";
import type { DataModel } from "./_generated/dataModel";

export const { runs, answer, places, watching, push, activity } = exposeWatchApi<DataModel>(
  components.wake,
  {
    app: "acme",
    // What the agent's plan includes, read from your tables at each call.
    plan: async (ctx, { owner }) => {
      const paid = await isOnPaidPlan(ctx, owner);
      return { devices: paid ? "included" : "not-in-plan", alerts: "not-in-plan" };
    },
  },
);
```

Without `plan`, devices and alerts are included. On a plan without
devices, every watch call but `wake:watching` throws
`ConvexError("not-in-plan")`, and forget still forgets. `registerRoutes`
already serves `POST /wake/v1/watch`, with CORS, so a device in a browser
can call it. A Web Push endpoint is taken only on a browser's push service
(`WEB_PUSH_HOSTS`).

**The watch code.** Make one only in your own interface, for the agent's
owner signed in there, when they ask to add a device, and only where the
plan includes devices. There is no public function for it, so nothing a run
can reach makes one. It needs real randomness, so call it from an action:

```ts
const { code } = await wake.issueWatchCode(ctx, { agent, agentName, owner, tool });
return { code, link: watchLink("acme.dev", code) }; // show the link as a QR code too
```

**Alerts.** A device tells you where it takes alerts (`wake:push`). Send
them only while the plan includes alerts, and only what the spec allows (no
text): `wake.alertTargets(ctx, { agent, kind, summons? })` lists the devices
that want an alert of that kind, how to reach each, and the summons's Live
Activity token on each that has one.

## Check it

```bash
wakectl check acme.dev
```

It probes your app the way Wake will, with inputs your app must refuse, so
it pairs nothing and changes nothing.

In your own tests, register the component with convex-test:

```ts
import wake from "@abyssinia-labs/wake-convex/test";

const t = convexTest(schema, modules);
wake.register(t);
```

## Develop

```bash
bun install
bun run --cwd packages/convex test
bun run --cwd packages/convex typecheck
```

Code generation needs a Convex deployment. A local, anonymous one is
enough: `CONVEX_AGENT_MODE=anonymous bunx convex init`, then
`bunx convex codegen --component-dir ./src/component`. Commit what it
writes under `_generated`.

## License

[MIT](LICENSE) © Abyssinia Labs LLC
