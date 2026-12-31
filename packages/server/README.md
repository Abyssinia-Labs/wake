# @abyssinia-labs/wake-server

The server half of [wake/v1](../../docs/spec/wake-v1.md) for any TypeScript
app, over the HTTP transport: no Convex needed. Add it and your users'
coding agents (Claude Code, Codex, Cursor) start on their own machines when
someone assigns them work or mentions them, through [Wake](../../README.md).
Storage is [Drizzle](https://orm.drizzle.team) on Postgres (node-postgres,
postgres.js, Neon, PGlite) or SQLite (Cloudflare D1, libSQL / Turso).

You decide **what** summons an agent and write the prompt. This keeps the
rest: pair codes and place keys (stored as hashes), places, the summons's
life, the race to claim, the thirty-minute unclaimed notice, run names and
sessions, a person's runs list, revocation, and the routes Wake calls,
with the pending list as server-sent events. It also serves
[devices that watch](#devices-that-watch): a phone or a browser where an
agent's owner sees its runs and answers asks.

## Install

```bash
bun add @abyssinia-labs/wake-server drizzle-orm
```

Add the tables to your Drizzle schema and migrate as usual:

```ts
export {
  wakeCodes,
  wakeDevices,
  wakeLimits,
  wakePlaces,
  wakeRevoked,
  wakeSummonses,
  wakeWatchCodes,
} from "@abyssinia-labs/wake-server/drizzle";
```

(or run `WAKE_TABLES_SQL`, which is safe to run again).

**Upgrading from 0.6?** Incidents add two columns,
`wake_summonses.incident` and `wake_places.incidents_at`, and two indexes.
Migrate before you deploy the new release: drizzle-kit finds them, and
`WAKE_TABLES_SQL` run again adds them. On SQLite, run
`WAKE_SQLITE_0_7_UPGRADE` once.

**Upgrading from 0.5?** 0.6 added two tables (`wake_limits` for
rate limits, `wake_revoked` for revoked agents) and indexes, and no
columns. Migrate them before you deploy it: drizzle-kit finds them,
`WAKE_TABLES_SQL` run again adds them, and on SQLite
`WAKE_SQLITE_0_6_UPGRADE` does (only `CREATE … IF NOT EXISTS`, so safe to
run twice). Rows you already have need nothing: the sweep (below) ends a
claim, an ask or an open summons made before the upgrade by its
`updated_at`. Then add the sweep to a timer.

**Upgrading from 0.4?** Devices that watch add two tables and three
columns (`wake_places.last_claim_at`, `wake_summonses.asker_name` and
`waiting`). Migrate them before you deploy the new release: drizzle-kit
finds them, and `WAKE_TABLES_SQL` run again adds them. On SQLite, run
`WAKE_SQLITE_DEVICES_UPGRADE` once.

## Wire it up

```ts
import { drizzleStore } from "@abyssinia-labs/wake-server/drizzle";
import { discovery, Wake, wakeHandler } from "@abyssinia-labs/wake-server";

export const wake = new Wake({ app: "acme", store: drizzleStore(db), keyPrefix: "acme_" });
const routes = wakeHandler(wake);
```

`wakeHandler` takes a `Request` and answers a `Response` for its own
routes (`…/wake/v1/pair`, `forget`, `pending`, `claim`, `started`,
`finish`, `waiting`, and the watch routes), or `null` for any other path. In a Next.js route handler,
`app/api/wake/v1/[route]/route.ts`:

```ts
const handle = async (req: Request) => (await routes(req)) ?? new Response(null, { status: 404 });
export { handle as GET, handle as POST };
export const dynamic = "force-dynamic";
```

Hono: `app.all("/api/wake/v1/*", async (c) => (await routes(c.req.raw)) ?? c.notFound())`.

And discovery, at `https://<your domain>/.well-known/wake`:

```ts
Response.json(discovery({ httpBase: "https://acme.dev/api" }));
```

An app that makes no watch codes serves none of the watch routes:
`wakeHandler(wake, { devices: false })` answers `null` for them (your
404), and `wakectl check` sees that devices aren't served. Forget still
closes place keys.

## Rate limits

**Put an edge rate limit in front of `/wake/v1/*`.** Nothing here counts
every caller together, since that is a limit one attacker fills to shut
pairing for everyone; so what bounds your bill and an attacker's guessing
rate is a rate limit where requests reach you: a Cloudflare rate-limiting
rule on `/wake/v1/*`, or your platform's. Something like 60 requests a
minute per address is far more than Wake needs. Guessing stays hopeless
behind it: even at 100 tries a second without pause, against an agent
that always holds three live ten-minute codes, one guess in about 70 years
hits, and that pace would show on your bill long before.

**Per-address limits, once you say which header to trust.** Pair, watch
and forget then count tries from one address in fixed windows, each count
taken before it is judged, so tries in parallel can't slip past:

| Route | A minute, per address | Wrong an hour, per address |
| --- | --- | --- |
| pair, watch | 10 | 30 |
| forget | 30 | 60 |

Past one, the route answers `429 rate_limited` with `Retry-After`. A
refused try is still counted (one upsert, or two), so it isn't free; it
spends no code. Change them with `new Wake({ limits: { pair: { perIp: 20 } } })`,
or `limits: false` for none. A body of the wrong shape is refused before
anything is counted. A wrong try is a code that is wrong, used or expired,
or a key that opens nothing; a revoked agent's code was real, so its `403`
is not one.

They are off until you say which header to trust, since a header the
caller writes would let it dodge its own limit or spend someone else's.
Name one your proxy writes on every request, overwriting what the caller
sent (the safest), or appending. `trustHeader` reads from the end, where a
caller can't write: the last entry, or with `{ hops: 2 }` the second from
last, behind two proxies that each append. An IPv6 address counts by its
/64:

```ts
wakeHandler(wake, { clientIp: trustHeader("cf-connecting-ip") }); // Cloudflare
wakeHandler(wake, { clientIp: trustHeader("fly-client-ip") }); // Fly
wakeHandler(wake, { clientIp: trustHeader("x-forwarded-for", { hops: 2 }) }); // CDN, then a load balancer
```

**An origin reachable around the proxy goes around it.** If your server
also answers on an address that skips your proxy (a platform URL like
`*.fly.dev` or `*.vercel.app`, or the origin's own IP), a caller there
skips your edge rule and writes any header that rule would have set.
`trustHeader` is only sound when the origin is reachable only through the
proxy (firewalled to the proxy's addresses, or with Cloudflare's
authenticated origin pulls), or when the header is one a caller can't
forge. Otherwise leave `clientIp` out.

An agent holds at most three live pair codes and three live watch codes:
making a fourth spends the oldest.

## Upkeep: the sweep

Nothing waits for ever. Call `wake.sweep()` from a timer every 5 to 15
minutes, again while it answers `done: false`:

```ts
// a cron route, a Worker's scheduled(), setInterval in a long-lived server
let done = false;
while (!done) ({ done } = await wake.sweep());
```

Each call reads at most 100 rows of each kind, by index, and only rows
that are due, so a sweep with nothing to do reads nothing. It:

- fails a claimed run whose machine said nothing (claim, `started`,
  `waiting`) for 24 hours, or 7 days while it waits on its owner, with a
  reason people read, and tells your `finished` hook;
- drops an ask nobody answered in 7 days, and an open summons no machine
  took in 7 days;
- deletes pair and watch codes an hour after they expire, rate-limit
  windows once they end, places and devices 30 days after they are
  forgotten, and summonses 90 days after they end.

Without the sweep a quiet claim still ends: the next `summon` about the
same subject finds it past its lease, fails it, and makes a new one.
Forgetting a place (its key, or `forgetPlace`) fails what it was running.

## Call it from your app

The same calls as the Convex component:

| Call | When |
| --- | --- |
| `wake.issueCode({ agent, agentName, owner, scope?, tool? })` | Your "pair Wake" tool. Answer with `pairCommand(domain, code)`. |
| `wake.summon({ agent, owner, askedBy, askerName?, scope?, subject, kind, target, repo?, branch?, commit?, base?, staging?, tools?, prompt })` | A person assigned or mentioned an agent. `askerName` is how the owner's devices say who asks. `commit` and after are an incident's, below. |
| `wake.answer({ id, yes })` | The owner answered a summons someone else made, in your app. |
| `wake.settle({ subject, agent?, kind?, state, reason })` | It stopped being wanted: unassigned, closed, answered. |
| `wake.forSubject(subject)` | Each agent's latest summons where it was made, with its `run` (name, tool, machine, and the session for the owner's eyes). |
| `wake.forOwner({ owner, scope?, limit? })` | A person's runs list. |
| `wake.places(agent)`, `wake.forgetPlace({ agent, place })` | An agent's machines. |
| `wake.issueWatchCode({ agent, agentName, owner, scope?, tool? })` | The owner, signed in to your app, adds a device. Show it with `watchLink(domain, code)`. |
| `wake.devices(agent)`, `wake.forgetDevice({ agent, device })` | The devices watching an agent, for its owner to see and remove. |
| `wake.alertTargets({ agent, kind, summons? })` | Which devices want an alert of `kind`, and how to reach each. |
| `wake.revokeAgent(agent)` | When you revoke an agent: for good. Its keys open nothing, its codes answer `403 agent_unavailable`, what waits is dropped and what runs fails. |
| `wake.sweep()` | From a timer: see [Upkeep](#upkeep-the-sweep). |
| `wake.deleteScope(scope)` | A workspace is deleted; call until `done`. |

It has no notion of who is signed in: check who may do what first. A
summons Wake would refuse is refused at `summon` with
`WakeError("INVALID_SUMMONS")`, a summons of a revoked agent with
`WakeError("AGENT_UNAVAILABLE")`, and a code Wake couldn't pair with (an
agent id or name the spec refuses) at `issueCode` with
`WakeError("INVALID_BODY")`.

**Incidents.** Your app can ask for a fix by itself when something breaks,
and for a second agent's check of it, once the agent's owner has consented
in your app; their machine asks for its own consent too:

```ts
const target = { kind: "incident", ref: "INC-7", url: "https://acme.dev/i/INC-7" };
const repo = "acme/widgets";
// Claude Code writes the fix, from what is live or the release that was rolled back.
await wake.summon({ agent: claude, owner, askedBy: owner, subject: "INC-7", kind: "incident", target, repo, branch: "inc-7-fix", commit: liveCommit, prompt });
// Codex checks one commit of it against what broke: no branch, and a subject per commit, since a
// live summons is joined. `tools` are your MCP tools it may call, and `staging` is where it is asked
// to replay the failure with them.
await wake.summon({ agent: codex, owner, askedBy: owner, subject: `INC-7:${fixCommit}`, kind: "incident-check", target, repo, commit: fixCommit, base: liveCommit, tools: ["getIncident", "replayEvent"], staging, prompt });
```

The check ends `done` with the reason `yes <commit> evidence=none: why` or
`no <commit> evidence=none: why`; `failed` means there is no answer. A yes
is a second agent's opinion, and Wake has proved none of it: never ship on
it alone. `hooks.ended` hears
both. `summon` throws `NO_INCIDENT_PLACE` while no machine of the agent's
runs a Wake that takes incidents: tell its owner to update it. The spec's [Incidents](../../docs/spec/wake-v1.md#incidents) has the
rules, what the prompt should say and what a machine refuses.

**Take a proof: `onProof`.** Where a machine's owner allows it, Wake runs
the test the checker named itself, on `base` and on `commit`, and sends what
it saw while the check still runs. Keep it beside the check:

```ts
new Wake({
  app: "acme",
  store,
  // Your own table: proofs (check_id text primary key, proof text).
  onProof: async (check, proof) => {
    await db.run(sql`insert into proofs select ${check.id}, ${JSON.stringify(proof)}
      where ${claimHeld(check)} on conflict do nothing`);
    const kept = await proofOf(check.id);
    if (!kept) return "over"; // the run ended first
    return sameProof(kept, proof) ? "kept" : "other_proof"; // sent twice is fine, another one isn't
  },
});
```

`claimHeld` comes from `@abyssinia-labs/wake-server/sqlite` or `/drizzle`
(on Postgres it is `db.execute`). It puts the check of the claim into the
statement that stores the proof. A separate check before it isn't enough:
the run can end in between, and the proof would turn up on a check you have
already judged.

The key, the running check and both commits are checked already. A proof
counts only once that check ends `done` with a yes, and only when `before`
is `failed` and `after` is `passed`; anything else speaks against the fix.
`earlier` names the tests, helpers, snapshots and test settings from before
the fix that it changed or removed: show it beside the proof, since a fix can
make a test ask for less. A proof can't rule out a test written to deceive:
it is for a person who also has the diff and the check. All of it comes from
the code under test: show it as text.

Wake can also make one `GET` or `HEAD` on a staging its owner listed. Take
that with `onRequestProof`, which works as `onProof` does, and keep it in a
table of its own; without it such a proof is refused as `shape`. It has a
`status` where the test's has a `result`, and `before` only when a staging
still ran the version that broke. It says what came back and judges nothing,
so never ship on it alone. With none of these hooks the route isn't served.

**Take a picture: `onPicture` and `onPictureProof`.** Where the owner lets
it, Wake opens a page of that staging and photographs it. Each picture comes
first, by `POST /wake/v1/prove/picture`, and then the proof that names them by
the ids you gave:

```ts
onPicture: async (check, jpeg) => {
  if ((await picturesOf(check.id)).length >= 2) return null; // no more for this check
  const id = crypto.randomUUID();
  await db.run(sql`insert into pictures (id, check_id, sent_at, named) values (${id}, ${check.id}, ${Date.now()}, 0)`);
  await bucket.put(id, jpeg);
  return id;
},
onPictureProof: async (check, proof) => {
  const ours = await picturesOf(check.id);
  const named = [proof.before, proof.after].flatMap((one) => (one ? [one.picture] : []));
  if (!named.every((id) => ours.includes(id))) return "other_proof"; // not one you gave for this check
  const kept = await keep(check, proof); // as in onProof
  if (kept === "kept") for (const id of named) await db.run(sql`update pictures set named = 1 where id = ${id}`);
  return kept;
},
```

The key, the running check and that it is a JPEG of at most a megabyte are
checked already; which ids are this check's, only you know. Give each picture
an id of its own, also when two have the same bytes. It takes both hooks:
with one alone, none is taken.

A picture's proof can fail to come: the check ends, or the network does. So
remove, now and then, the pictures no proof names a while after their check
has ended, where you run your other clean-ups:

```ts
// Two days are longer than any check lasts. `named` is set where the proof is kept.
const left = await db.all(sql`select id from pictures where named = 0 and sent_at < ${Date.now() - 2 * 86_400_000}`);
for (const { id } of left) {
  await bucket.delete(id);
  await db.run(sql`delete from pictures where id = ${id}`);
}
```

`hooks.ended` alone isn't enough for that: a picture can arrive in the moment
its check ends. Show pictures only to people who may read the repository, and
serve them as `image/jpeg` and nothing else.

**Let Wake merge a live fix: `merges`.** Once a fix is live from its own
branch, the default branch still lacks it. With `merges`, Wake's own process,
never an agent's run, merges the pull request at exactly the commit you name:

```ts
new Wake({
  app: "acme",
  store,
  merges: {
    // This owner's alone: approved by them at exactly `head`, live, and not settled.
    list: ({ owner }) => liveFixes(owner), // [{ id, repo, pull, head, branch, base }]
    merged: async ({ owner }, { id, pull, head, outcome }) => {
      // `weight` is 0 without an outcome, and 2 or more once one settled the fix.
      const [text, counts] = [JSON.stringify(outcome), weight(outcome)];
      const kept = await db.all(sql`update fixes set outcome = ${text}, weight = ${counts}
        where id = ${id} and owner = ${owner} and pull = ${pull} and head = ${head}
          and (weight < ${counts} or outcome = ${text}) returning id`);
      return kept.length > 0; // `merged` wins, and the same again is fine
    },
  },
});
```

The key and the outcome's shape are checked already; whose fix it is, only
you know. `branch` has to be named as a fix's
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
Without `merges` neither route is served.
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

**Keep your own record in step: `hooks.ended`.** A summons ends in many
ways, some of them on its own: a run's finish, your `settle`, the owner's
no, a deadline or a lease in the sweep, a forgotten place, a revoke. If
you keep your own row for it (a task with a "live" flag), clear it here,
or it stays live for good:

```ts
new Wake({ app: "acme", store, hooks: { ended: (summons) => markTaskEnded(summons.subject, summons.state) } });
```

It is called after the change is kept, and awaited; a hook that throws is
ignored. `hooks.finished` hears only claimed runs. `wake.finish(...)`
answers whether it ended the place's run: false, never a throw, for
another place's summons or one already ended.

The prompt is read only by the claim that wins it: every list leaves the
column out, so a list of fifty costs fifty small rows however long the
prompts. On SQL that is enough (Postgres keeps long text apart from the
row), so the prompt stays a column and needs no migration.

## Devices that watch

An agent's owner can follow its runs and say yes or no to an ask from a
phone, a browser or a desktop app (the spec's
[Devices that watch](../../docs/spec/wake-v1.md#devices-that-watch)). Each
device holds a watch key for one agent. A watch key opens only the watch
routes (`watch`, `runs`, `answer`, `places`, `watching`, `push`,
`activity`), and a place key opens none of them, so nothing a run can
reach can say yes. `wakeHandler` serves them, with `runs` as server-sent
events like `pending`, and CORS so a device in a browser can call them.

**The plan.** Say what an agent's plan includes, and it is asked at each
watch call:

```ts
const wake = new Wake({
  app: "acme",
  store,
  plan: async ({ agent, owner, scope }) => ({
    devices: (await isPaid(owner)) ? "included" : "not-in-plan",
    alerts: "not-in-plan",
  }),
});
```

Without `plan`, devices and alerts are included. On a plan without
devices, every watch route but `watching` answers `402 not-in-plan`, and
`issueWatchCode` throws `WakeError("NOT_IN_PLAN")`. Forget still forgets.

**The watch code.** Make one only in your own interface, for the agent's
owner signed in there, when they ask to add a device. No route makes one,
so nothing a run can reach does:

```ts
const { code } = await wake.issueWatchCode({ agent, agentName, owner, tool });
return { code, link: watchLink("acme.dev", code) }; // show the link as a QR code too
```

**Alerts.** A device tells you where it takes alerts (`push`). Send them
only while the plan includes alerts, and only what the spec allows (no
text). `wake.alertTargets` lists the devices that want an alert of that
kind, how to reach each, and the summons's Live Activity token on each
device that has one.

## The pending stream

A change made in the same process reaches Wake at once. With several
instances behind a load balancer, each stream also reads the list again
every `pollMs` (10 s), so a change made elsewhere arrives within that. On a
host with a time limit per request (serverless), set `maxStreamMs` under
it; Wake reconnects when the stream ends:

```ts
wakeHandler(wake, { maxStreamMs: 25_000 });
```

## Try it

[`example/server.ts`](example/server.ts) is the smallest app that serves
wake/v1 this way, on Bun with Postgres in-process:

```bash
bun packages/server/example/server.ts
wake check localhost:3210
```

## On SQLite, and Cloudflare D1

The same tables for SQLite are in `@abyssinia-labs/wake-server/sqlite`:

```ts
import { drizzle } from "drizzle-orm/d1";
import { sqliteStore } from "@abyssinia-labs/wake-server/sqlite";

const wake = new Wake({ app: "acme", store: sqliteStore(drizzle(env.DB)), keyPrefix: "acme_" });
```

Create them with drizzle-kit from `wakePlaces`, `wakeCodes`,
`wakeSummonses`, `wakeWatchCodes`, `wakeDevices`, `wakeLimits` and
`wakeRevoked`, or run the statements in `WAKE_SQLITE_TABLES` (one per
entry, as D1 takes them). Tables made by 0.6 take
`WAKE_SQLITE_0_7_UPGRADE`, once; tables made by 0.5 take
`WAKE_SQLITE_0_6_UPGRADE` (safe to run again) and then that; tables made by
0.4 or earlier take `WAKE_SQLITE_DEVICES_UPGRADE`, once, which includes both. Run
them before the new release runs on the tables. The store takes an async driver (D1, libSQL); a
sync one such as bun:sqlite goes through `drizzle-orm/sqlite-proxy`.

On Workers with D1 the pending stream's re-reads cost rows read, not time
awake, so an idle app costs next to nothing. Each Worker request runs on
its own, so a summons reaches an open stream on its next read, within
`pollMs` (10 s by default; lower is quicker and reads more rows). Set
`maxStreamMs` to keep each stream inside a request's limits; Wake
reconnects.

## Other databases

Storage is the `WakeStore` interface. Prisma is planned. A store of your
own also keeps watch codes and devices (`insertWatchCode`, `useWatchCode`,
`insertDevice`, `deviceByKeyHash`, `deviceById`, `devicesOf`,
`patchDevice`), lists an agent's latest summonses (`latestOf`), and since
0.6 keeps rate-limit windows (`limitCount`, `limitHit`), revoked agents
(`revoke`, `isRevoked`), the cap on live codes (`spendOldCodes`), the
indexed reads (`liveAbout`, `claimedBy`, `staleSummonses`, `placesByIds`,
`promptOf`) and the sweep's deletes (`sweepDelete`). Its summons reads
leave the prompt out; `promptOf` alone reads it. The Drizzle stores are
the reference.
