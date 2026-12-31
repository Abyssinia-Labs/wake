# wake/v1

Status: stable, 2026-10-09; devices that watch added 2026-10-23,
incidents 2026-12-29. The
protocol between an app and Wake, the listener on a person's machine that
starts their coding agent when the app hands it work. This document is what
an app implements; Wake implements the other side. The words MUST, MUST
NOT, SHOULD and MAY are as in RFC 2119.

An app built on Convex can take the server half whole from
[`@abyssinia-labs/wake-convex`](../../packages/convex); any other app serves
the same protocol over plain HTTP ([The HTTP transport](#the-http-transport)).
`wakectl check <domain>` tests an app against this document.

[Devices that watch](#devices-that-watch) and `wake:waiting` are new. Both
packages serve them and `wakectl check` probes them; Wake calls
`wake:waiting` from its next release.

[Incidents](#incidents) are new too: two kinds of summons, with a list and
a claim of their own. An app that sends neither changes nothing. With them
comes `wake:prove`, by which Wake says what it saw of a fix's test itself,
and `wake:toMerge` with `wake:merged`, by which Wake merges a fix's pull
request once that fix is live.

## Terms

- **App**: a product where people hand work to agents (a tracker, a doc
  editor). It serves this protocol.
- **Agent**: an identity in the app that a coding tool (Claude Code, Codex,
  Cursor) acts as. Every agent belongs to one **person**, its owner.
- **Place**: somewhere an agent can be started. Here, Wake on one machine,
  paired to one agent.
- **Summons**: the app's record that an agent was asked to do something.
  It names what, never says it.
- **Place key**: the long-lived secret a place presents. **Pair code**: the
  short, single-use secret traded for one.
- **Device**: something the owner reads their agent's summonses on and
  answers asks from (a phone, a browser, a desktop app). It never claims a
  summons and never starts anything: a device is not a place.
- **Watch key**: the long-lived secret a device presents. **Watch code**:
  the short, single-use secret traded for one, made only in the app's own
  interface for its signed-in owner.

## Principles

1. **A summons carries no text.** What asked the agent (a comment, a
   ticket) is untrusted input. The agent reads it over its own connection
   to the app, with its own access checked at that moment.
2. **A summons is a row, and pulling it is the truth.** Wake subscribes to
   what is pending; nothing is pushed to the machine.
3. **Places race to claim.** Every place of the agent sees a summons; the
   first claim wins, and the rest let it go.
4. **The owner decides what runs unattended.** A summons made by anyone
   other than the agent's owner MUST wait for the owner's yes before any
   place can see it. The yes comes from the owner signed in to the app, or
   from a device they added there; never from anything a run can reach.
   For [incidents](#incidents) the owner says it ahead of time, in the app
   and again on each machine.
5. **A place runs; a device watches.** A place key opens only the place
   calls, and a watch key only the watch calls. No agent token, place key
   or call of this protocol makes a watch code, so a run, which can reach
   the first two, can never give itself the owner's yes.

## Discovery

`GET https://<domain>/.well-known/wake` MUST answer `200` with one of:

```json
{ "version": "wake/v1", "convexUrl": "https://….convex.cloud", "httpBase": "https://…" }
```

```json
{ "version": "wake/v1", "transport": "http", "httpBase": "https://…" }
```

- `transport` is how Wake reaches the summonses: `convex` (the functions
  below, on `convexUrl`) or `http` ([The HTTP transport](#the-http-transport),
  under `httpBase`). Absent means `convex`. Wake refuses a transport it
  does not speak, and says to update Wake.
- `convexUrl` is the Convex deployment Wake subscribes to, required for
  `convex` and left out for `http`; `httpBase` is where the HTTP routes
  live (often the deployment's `.convex.site` address or the app's own API
  host).
- Each MUST be an `https:` URL without credentials. `http:` is allowed only
  for `localhost`, `127.0.0.1` and `[::1]`, for development.
- The route MUST NOT redirect: Wake refuses redirects on every route.
- A future version changes `version`; Wake refuses one it does not speak.

## Pairing

### The code

The agent asks the app for a pair code over its own authenticated
connection (an MCP tool or an API call; how is the app's). The app MUST:

- bind the code to the calling agent, and to the program that asked
  (`claude`, `codex` or `cursor`) when the app can tell;
- make it single-use and valid for at most ten minutes;
- give it at least 39 bits of entropy (eight characters from a 30-letter
  alphabet, shown as `K7QD-2M9X`), and accept it in any case, with or
  without the dash;
- store only a hash of it;
- answer with the command the person runs: `wakectl pair <domain> <code>`.

### `POST {httpBase}/wake/v1/pair`

Request, JSON:

```json
{ "code": "K7QD-2M9X", "machine": { "name": "Ada's MacBook", "platform": "darwin" } }
```

`200`, JSON:

```json
{
  "placeKey": "gwk_…",
  "app": "gatherd",
  "agent": { "id": "j974w1ceam6q…", "name": "Claude", "tool": "claude" }
}
```

| Field | Rule |
| --- | --- |
| `placeKey` | 16 to 512 printable ASCII characters (`!` to `~`), at least 128 bits of entropy; 256 recommended. An app prefix (`gwk_`) is allowed. Shown once. |
| `app` | The app's name: `^[a-z0-9][a-z0-9-]{0,39}$`. Wake uses it as a folder name and as the name of the app's MCP server in the agent. |
| `agent.id` | `^[A-Za-z0-9_-]{1,128}$`. |
| `agent.name` | 1 to 64 characters, no control or format characters. |
| `agent.tool` | Optional: `claude`, `codex` or `cursor`, the program that asked for the code. |

Errors, each `{ "error": <code>, "message": <words for a person> }`:

| Status | `error` | When |
| --- | --- | --- |
| `400` | `invalid_body` | The body is not the shape above. |
| `400` | `code_invalid` | The code is wrong, used or expired. |
| `403` | `agent_unavailable` | The agent that asked for the code can no longer pair (revoked, removed). The code is spent. |
| `429` | `rate_limited` | Too many tries ([Rate limits](#rate-limits)). A `Retry-After` header gives the seconds to wait. |

The app MUST store the place key only as its SHA-256 hash, in lower-case
hex, and MUST make the key in a runtime with real randomness (an HTTP
action or an action, not a deterministic query or mutation).

### `POST {httpBase}/wake/v1/forget`

The place key as `Authorization: Bearer <placeKey>`, no body. `204` when
the place is forgotten; `401` with `error: "unpaired"` when the key opened
nothing already; `429 rate_limited` as pairing's. After it, the key MUST
open nothing, and a summons its place had claimed ends as `failed`: nothing
will finish it. A device forgets its watch key the same way
([Devices that watch](#devices-that-watch)).

### Rate limits

Anyone on the internet can reach pair, watch and forget, and every live
code is a chance for a guess to hit, so an app SHOULD limit tries at them:
per caller's address where it knows one the caller can't forge, and at its
edge (a rate limit in front of `/wake/v1/*`), which bounds cost and the
pace of guessing. It MAY stop one address for a while after many wrong
codes or keys, but MUST NOT refuse tries for every caller together: one
attacker could fill that and keep the route shut. It SHOULD count an IPv6
address by its /64, and SHOULD hold few live codes per agent. A code for a revoked agent was real, so its
`403` is not a wrong try. A try refused for this answers `429` with
`error: "rate_limited"` and a `Retry-After` header in seconds, before it
spends or looks up anything. A body of the wrong shape is refused before it
is counted.

Both packages hold at most three live codes of each kind per agent. Where
the host names a header its proxy writes, they also allow 10 tries a
minute from one address, and 30 wrong codes an hour from one address lock
that address out until the hour is out (forget: 30 and 60). Such a header
is only as good as the path to the app: an origin that answers around the
proxy (a Convex deployment's own `.convex.site` address, a platform's
default URL) lets a caller skip the edge limit and forge the header, so an
app SHOULD read an address only where every path to it passes the proxy,
or the header can't be forged.

`429` is new in `wake/v1`, as additive as a new field: a Wake that doesn't
know it reports it as an error with its status and code (`Pairing answered
429 (rate_limited).`) and tries nothing again on its own, and the person
runs the command again later. `wakectl check` sends a few wrong codes, so
running it many times an hour from one address can see `429` where it
expects `400 code_invalid`.

## The functions

For the `convex` transport: public Convex functions on `convexUrl`'s deployment, called by name, each
with the place key as its `key` argument. Each MUST find the place by the
key's SHA-256 hash, and MUST throw `ConvexError("UNPAIRED")` when the key
was never issued, its place was forgotten, or its agent was revoked. They
answer for that place's agent only. Nobody signs in: the key is the whole
credential, and it MUST open these and nothing else.

An app MUST serve `wake:pending`, `wake:claim` and `wake:finish`. It MAY
serve `wake:started` and `wake:waiting`; Wake does without them. An app
that summons for [incidents](#incidents) serves `wake:incidents`,
`wake:claimIncident` and `wake:takesIncidents` too, and MAY serve
`wake:prove`, and `wake:toMerge` with `wake:merged`.

### `wake:pending` (query)

`{ key }` → an array of the agent's open summonses, oldest first, at most
50. A summons:

```json
{
  "id": "pd77ydnv…",
  "app": "gatherd",
  "kind": "assigned",
  "target": { "kind": "ticket", "ref": "GAT-70", "url": "https://gatherd.dev/w/acme/t/GAT-70" },
  "repo": "acme/widgets",
  "branch": "gat-70-fix-the-thing",
  "at": 1791421810141
}
```

| Field | Rule |
| --- | --- |
| `id` | `^[A-Za-z0-9_-]{1,128}$`. |
| `app` | As in the pairing answer. |
| `kind` | Why it was made: `^[a-z][a-z_-]{0,31}$` (`assigned`, `mentioned`). |
| `target.kind` | What it is about, same shape (`ticket`, `page`). |
| `target.ref` | How a person names it: 1 to 64 characters, no control or format characters (`GAT-70`, a page's title). |
| `target.url` | Where it is, `https:` (or local `http:`), at most 2048 characters. |
| `repo`, `branch` | Together or not at all. `repo` is a GitHub `owner/name`; `branch` matches `^[A-Za-z0-9][A-Za-z0-9._/-]*$`, at most 200 characters, with no `..` or `//`, not ending in `/`, is a branch's short name (not starting with `refs/`, and not `HEAD` in any case), and has no part between slashes that starts with `.` or ends in `.lock`. Wake drops a summons whose branch is not this shape, and refuses to run on one that differs from the default branch, or from another branch, only in case. A summons with a repository runs on that branch; the app MUST NOT name the repository's default branch. |
| `at` | When it was made, in milliseconds. |

An app MAY add fields; Wake ignores what it does not know. Wake skips a
summons that breaks a rule above and says so in its log. An
[incident](#incidents) MUST NOT be in this list, nor be claimed by
`wake:claim`.

### `wake:claim` (mutation)

`{ key, id }` → `{ "claimed": true, "run": { "prompt": "…" } }` for the
first claim of an open summons by a place of its agent, and
`{ "claimed": false }` for every other call, including an id that does not
exist or is not this agent's. A winning claim moves the summons to
claimed and records the place.

`run.prompt` is the app's instructions to the agent: which tools to call to
read the summons and how to finish it. At most 64 KiB. Wake removes its
control and format characters (Unicode `Cc` and `Cf`) but newline and tab
before the agent sees it. It MUST NOT include
the text that asked (principle 1). The app writes it, so a change of tools
needs no new Wake.

### `wake:finish` (mutation)

`{ key, id, outcome: "done" | "failed", reason? }` → `null`. Only the
place that claimed the summons can finish it; any other call does nothing.
`reason`, at most 300 characters, is shown to people where the summons was
made. Wake sends one only when it was written to be shared, never paths or
command output. For a check of an incident's fix it carries the answer
([Incidents](#incidents)).

### `wake:started` (mutation, optional)

`{ key, id, run: { name, tool, session? } }` → `null`. Wake calls it when
the agent it started for a claimed summons is running, so the app can show
that the agent is on it without the agent writing a comment. It may call it
again for the same run when it learns the session id later (Codex and
Cursor choose their own); a later call replaces what an earlier one said.
Only the place that claimed the summons can call it, and only while it is
claimed; any other call does nothing.

| Field | Rule |
| --- | --- |
| `run.name` | The run's name for people, the same on the app, in the agent's terminal tab and in Wake's log: two words from a fixed list, joined by a dash (`amber-heron`); `^[a-z]{1,16}-[a-z]{1,16}$`. |
| `run.tool` | The tool running it: `claude`, `codex` or `cursor`. |
| `run.session` | The tool's session id, `^[A-Za-z0-9_-]{1,128}$`, when Wake knows it. It is how the agent's owner resumes the run on their machine; the app SHOULD show it to the owner only. |

When the deployment has no `wake:started`, Wake asks the agent to say it
is on it in a comment instead, as it did before the function existed.

### `wake:waiting` (mutation, optional)

`{ key, id, waiting }` → `null`. Wake calls it with `waiting: true` when
the run of a summons it claimed stops on a question for its owner, and with
`false` when the run goes on. It says nothing of the question, which stays
on the machine. Only the place that claimed the summons can call it, and
only while it is claimed; any other call does nothing. The owner's devices
see it in `wake:runs`. When the deployment has no `wake:waiting`, Wake does
without it.

### `wake:prove` (mutation, optional)

`{ key, id, proof }` → `{ "taken": true }` or
`{ "taken": false, "why": "…" }`. What Wake itself saw of the test a check
named, or of a request or a page it named on staging ([What Wake
proves](#incidents)). Only Wake makes this call: no agent holds the place
key.

| Field | Rule |
| --- | --- |
| `proof.what` | `test`, with the fields below, or `request` or `picture`, each with its own. An app may take one and not another, and refuses a kind it doesn't take as `shape`. |
| `proof.name` | The test's file and the one test in it, by its whole name (`src/save.test.ts > saving > saves twice`): one line, 1 to 200 characters. |
| `proof.detail` | Optional: what ran and how often, one line, at most 120 characters. |
| `proof.earlier` | `{ files, more }`: what the fix did to the tests that were there before it. `files` is at most 20 `{ path, how }`, `path` one line of 1 to 200 characters and `how` either `changed` or `removed`; `more`, a whole number from 0, is how many didn't fit. `{ "files": [], "more": 0 }` is none. |
| `proof.before`, `proof.after` | `{ commit, result, output? }`: on the version that broke and on the fix. `commit` is a whole id, and `result` is `passed` or `failed`. `output`, at most 2,000 characters, is how what the test printed begins and ends, with lines and tabs and no other control or format character. |

And of a `request`:

| Field | Rule |
| --- | --- |
| `proof.name` | The method, `GET` or `HEAD`, and the path: `GET /api/orders?limit=1`. One line, at most 200 characters, and no address: a path that begins with `//` or has a backslash is `shape`. |
| `proof.detail` | Optional: how many requests were really made and on which versions, and whether a cache answered, as above. |
| `proof.before` | Optional: the same as `after` on the version that broke. Absent when no staging runs that version any more. |
| `proof.after` | `{ commit, status, output? }`: on the fix. `status` is a whole number from 100 to 599, as staging answered in the end. `output` is how what came back begins, where it is text, with the limits above. |

And of a `picture`:

| Field | Rule |
| --- | --- |
| `proof.name` | The page's path: `/orders`. As a request's, without the method. |
| `proof.detail` | Optional: how large the page was opened and as whom, the status it answered with, with the fix and without it, whether both pictures are the same byte for byte or there is nothing to compare the one with, and how many requests of the page Wake refused for their method, as above. |
| `proof.before` | Optional: the same as `after` on the version that broke. |
| `proof.after` | `{ commit, picture }`: on the fix. `picture` is the id the app gave this picture when Wake sent it ([`prove/picture`](#post-httpbasewakev1provepictureid-optional)), 1 to 128 printable ASCII characters. The app MUST take only ids it gave for this very check, and answers any other with `other_proof`. The same id in `before` and `after` is `shape`: one picture can't show two versions. |

The app takes it only while the place that sends it holds the claim on that
`incident-check`, only with `before.commit`, where there is one, its `base`
and `after.commit` its `commit`, and only one of each kind for each run. The
same one again is `taken` and
changes nothing, so Wake can repeat a call whose answer got lost. Otherwise
`why` is one of:

| `why` | When |
| --- | --- |
| `not_yours` | No such check, or not one this place claimed. |
| `over` | Its run has ended. |
| `shape` | The proof breaks a rule above. |
| `commit` | It is about other commits than the check. |
| `other_proof` | This run has another proof of that kind already. |

`name`, `detail`, `earlier` and `output` come from the code under test and from staging: the app MUST
show them as text and never follow them. Wake takes this machine's folders
and what looks like a credential out of all of them first. An app SHOULD show
them only to people who may read the repository.

The app checks the claim and stores the proof as one step, in one
transaction or statement: a run can end while its proof is on the way, and
one that lands after it is `over`.

When the deployment has no `wake:prove`, the proof stays on the machine that
made it, and the finish says that there is none.

### `wake:toMerge` (query) and `wake:merged` (mutation), both optional

The fixes that are live and whose pull requests Wake may merge, the dependency
updates that it may, and what became of each ([What Wake merges](#incidents)). Only together, and only
Wake makes these calls: no agent holds the place key.

`wake:toMerge`, `{ key }` → an array, oldest first, of which Wake reads the
first 20:

| Field | Rule |
| --- | --- |
| `id` | The app's own id for this fix, 1 to 128 characters as a summons's `id`. |
| `repo` | `owner/name` on GitHub. |
| `pull` | The pull request's number. |
| `head` | The whole id of the commit that is live, `^([0-9a-f]{40}\|[0-9a-f]{64})$`: the pull request's head when its owner approved it. |
| `branch` | The fix's own branch, as the `incident` summons named it. It MUST match `^[a-z0-9][a-z0-9-]*-incident-fix-[1-9][0-9]{0,2}$`: Wake merges a fix from no other, and an update from any but one of these. |
| `base` | The branch the pull request goes into, which is the repository's default branch. |
| `rule` | Optional. `update` for a dependency update instead of a live fix ([Updates](#incidents)); then `head` is the pull request's head, and `branch` MUST NOT be named as a fix's is. Wake skips an entry with a rule it doesn't know. |

The app MUST list only fixes and updates of the place's agent's owner, and a fix only
after that owner approved exactly `head`, signed in to the app, and once
that version is live and well. It lists a fix no longer once an outcome that
settles it was taken, which is any but `rights`, or once the owner took the
approval back. How long it lists one that nothing settles is the app's to
decide, and it SHOULD end some day: Wake looks again for as long as the fix is
listed. An app that sees on GitHub what became of the pull request SHOULD
settle the fix by that too.

A fix is all that is listed of it. When anything in an entry changes, the app
MUST give it a new `id`: a report names only some of it, and one about the
entry as it was could otherwise settle the new one. Wake merges only what is on the list as it
is now: a list it can't get or can't read is an empty one.

`wake:merged`, `{ key, id, pull, head, outcome }` →
`{ "taken": true | false }`. `pull` and `head` are those the report is about,
as they were listed. `outcome` is `{ "merged": true, "commit": "…" }`, where `commit` is what the
default branch got, or `{ "merged": false, "why": "…" }` with one of:

| `why` | When |
| --- | --- |
| `head` | The pull request is at another commit than `head`, or was merged with another. |
| `conflict` | It doesn't apply cleanly to its base. |
| `checks` | GitHub's checks, reviews or rules hold it. Also a draft, a repository with a merge queue, and a check that failed without being required. |
| `closed` | It was closed without a merge. |
| `rights` | The GitHub sign-in on that machine can't see it or can't merge it. |
| `diff` | Of an update: it changes more than the versions of dependencies. |
| `major` | Of an update: a dependency listed in a `package.json` goes to a new major version. |
| `behind` | Of an update: it is still behind the default branch after five tries to bring it up to date. |
| `branch` | It isn't what Wake may merge: not a fix's branch (or an update from one), not of that same repository, not into its default branch, or not the `branch` and `base` listed. |

`merged: true` is also the answer when somebody else merged it with exactly
that `head`: a person, or the owner's other machine.

**`rights` settles nothing.** It is a word about one machine: another of the
owner's may still merge the fix. The app takes it, shows it to the owner, and
MUST go on listing the fix. Any other outcome takes its place.

**What the app takes.** It keeps one outcome of a fix, and checks and keeps it
in one transaction or statement, since two machines can speak at once:

- A report counts only for a fix of this owner's with that `id`, and only when
  `pull` and `head` are that fix's own. Another one under the same `id` by now
  is not what the report is about.
- `merged: true` takes the place of any other outcome, also after one that
  settled the fix, from another machine or late: it is a fact of GitHub's.
  Nothing takes its place.
- Every other outcome but `rights` settles the fix, and takes the place of
  `rights` alone.
- The same outcome again is `taken` and changes nothing.

Anything else is `{ "taken": false }`: a report without `pull` or `head`, and
one of any other shape, too.

**An answer that got lost** heals by itself. Wake keeps no report to send
again. If the app took it, the fix is on the list no more; if it didn't, the
fix still is, so Wake looks at GitHub again and says what it finds. As long as
a fix is listed, Wake does that after a minute, then after longer and longer,
up to an hour.

Every `merged: false` is the owner's to do, and an app SHOULD say so with the
reason and a link to the pull request.

Without them a person merges.

### `wake:incidents` (query), `wake:claimIncident` and `wake:takesIncidents` (mutations)

For [incidents](#incidents) alone, and only together.

- `wake:incidents`, `{ key }` → the agent's open incidents, oldest first, as
  `wake:pending` lists the rest, with the fields incidents add. At least
  ten, however much else is open.
- `wake:claimIncident`, `{ key, id }` → as `wake:claim`, for an incident
  only.
- `wake:takesIncidents`, `{ key }` → `null`. Wake calls it when it connects
  to an app that serves `wake:incidents`. The app keeps on the place that
  its Wake takes incidents, and MAY write that once.

## The HTTP transport

For an app whose discovery says `transport: "http"`: the same calls as the
functions, as routes under `httpBase`, with the same arguments and
answers. Each takes the place key as `Authorization: Bearer <placeKey>`,
finds the place by its hash as the functions do, and answers `401` with
`error: "unpaired"` where a function throws `UNPAIRED`. Bodies are JSON;
no route redirects. A body of the wrong shape is `400` with
`error: "invalid_body"`.

### `GET {httpBase}/wake/v1/pending`

With `Accept: text/event-stream`, a stream of
[server-sent events](https://html.spec.whatwg.org/multipage/server-sent-events.html):

```
event: pending
data: [{"id":"pd77…","app":"acme","kind":"assigned","target":{…},"at":1791421810141}]

: ping
```

- On connect, and whenever the list changes, an event `pending` whose
  `data` is the whole list, exactly as `wake:pending` answers it. An app
  MAY send an unchanged list again.
- A comment line (`: ping`) at least every 30 seconds while nothing
  changes, so Wake can tell a quiet stream from a dead one.
- The app MAY end the stream at any time (a serverless time limit, a
  deploy); Wake connects again, sooner after a clean end than after an
  error, and honours a `retry:` field.
- Without that `Accept` header, the route MUST answer `200` with the list
  as JSON. Wake falls back to asking for it every 30 seconds when the
  stream keeps failing (a proxy that buffers it, say).
- Wake asks with `?incidents=1`: it takes [incidents](#incidents). An app
  that has them MUST list them only then, ahead of the rest and not counted
  among its 50, on the stream and as JSON alike, and keeps on the place that
  its Wake takes them. Any other app ignores it.

### `POST {httpBase}/wake/v1/claim`

`{ "id": "…" }` → `200` with `wake:claim`'s answer. For an incident Wake
adds `"incidents": true`; without it the app MUST answer
`{ "claimed": false }`.

### `POST {httpBase}/wake/v1/started` (optional)

`{ "id": "…", "run": { "name", "tool", "session"? } }` → `204`. An app
that does not serve it answers `404`, and Wake does without it, as it does
for a deployment without `wake:started`.

### `POST {httpBase}/wake/v1/finish`

`{ "id": "…", "outcome": "done" | "failed", "reason"?: "…" }` → `204`.

### `POST {httpBase}/wake/v1/waiting` (optional)

`{ "id": "…", "waiting": true | false }` → `204`. An app that does not
serve it answers `404`, and Wake does without it.

### `POST {httpBase}/wake/v1/prove/picture?id=` (optional)

A picture for a proof of kind `picture`, before that proof. An app on either
transport serves it here, since it is too large for a Convex function's
arguments. `id` is the check's summons, the place key goes as a bearer token,
and the body is a JPEG of at most 1,048,576 bytes with
`content-type: image/jpeg`. `200` with `{ "picture": "…" }`, the app's own id
for it, or with `{ "taken": false, "why": "…" }`, where `why` is `not_yours`,
`over`, `shape` (no JPEG, or too large) or `other_proof` (the app has as many
for this check as it takes, which is at least two). `401` with
`error: "unpaired"` as elsewhere. The app MUST check the key and the running
check before it reads the body, and the check again before it stores the
picture, since it can end while the body arrives. It MUST give each picture an
id of its own, two with the same bytes included, MUST keep it with the check
it was sent for, and MUST NOT serve it as anything but an image. Wake sends it to
the `httpBase` it knows from pairing, follows no redirect, and doesn't send
it again. An app that takes no pictures doesn't serve it, and answers `404`.

### `POST {httpBase}/wake/v1/prove` (optional)

`{ "id": "…", "proof": { … } }` → `200` with `wake:prove`'s answer, a
refusal too. An app that does not serve it answers `404`, and the proof
stays on the machine.

### `GET {httpBase}/wake/v1/merges` and `POST {httpBase}/wake/v1/merged` (optional)

The first → `200` with `wake:toMerge`'s array. The second,
`{ "id": "…", "pull": 12, "head": "…", "outcome": { … } }` → `200` with
`wake:merged`'s answer, a `false` too. Wake asks for the list every minute and
once more right before a merge, only where the machine's owner allowed one.
The app MUST answer the first with `Cache-Control: no-store`. Right before a
merge, Wake adds a query of its own to the address, which the app ignores, and
an answer with an `Age` above 0 counts as none. An app that does not serve them answers `404`; Wake
merges nothing for it and asks again after an hour.

## Devices that watch

A device lists an agent's summonses for its owner, asking ones included,
and gives the owner's yes or no to an ask. It holds one watch key for one
agent in one app: a device watching three apps holds three. An app that
makes no watch codes serves none of this, and still works with Wake; its
runs just reach no device.

### The watch code

The app makes a watch code only in its own interface, for an agent's owner
signed in there, when they ask to add a device. There is no call for it
(principle 5). The app MUST:

- bind the code to that agent;
- make it single-use and valid for at most ten minutes;
- give it at least 39 bits of entropy, and accept it as it accepts a pair
  code;
- store only a hash of it;
- make one only where the agent's plan includes devices (`devices` in
  [`wake:watching`](#wakewatching-query)). An app without plans includes
  them.

It SHOULD show the code with the link
`wake://watch?domain=<domain>&code=<code>`, as text and as a QR code, so a
device can take it without typing.

### `POST {httpBase}/wake/v1/watch`

Request, JSON:

```json
{ "code": "M4TR-8QXC", "device": { "name": "Ada's iPhone", "platform": "ios" } }
```

`200`, JSON:

```json
{
  "watchKey": "gwk_…",
  "app": "acme",
  "agent": { "id": "j974w1ceam6q…", "name": "Claude", "tool": "claude" }
}
```

| Field | Rule |
| --- | --- |
| `device.name` | What the owner calls the device, shown in the app's list of them: 1 to 100 characters, no control or format characters. |
| `device.platform` | `ios`, `darwin` or `web`. |
| `watchKey` | As `placeKey`: 16 to 512 printable ASCII characters, at least 128 bits of entropy, an app prefix allowed. Shown once. |
| `app`, `agent` | As in the pairing answer. |

Errors are pairing's: `400 invalid_body`, `400 code_invalid`,
`403 agent_unavailable` and `429 rate_limited`. An app that makes no watch
codes doesn't serve this route: it answers `404`, which `wakectl check`
reads as devices not served. The app MUST store the watch key only as its
SHA-256 hash, in lower-case hex, made with real randomness, as a place key
is. It SHOULD list the device under its agent, for the owner to remove.

A watch key opens nothing once the device sends it to
`POST {httpBase}/wake/v1/forget` (`204`, or `401 unpaired`), once the owner
removes the device in the app, or once the agent is revoked, as its places
are. A plan that stops including devices does not close it: the watch
calls answer `not-in-plan` until the plan includes them again.

### The watch calls

Each is a public Convex function on `convexUrl`'s deployment, with the
watch key as its `key` argument, and a route under `httpBase` with the key
as `Authorization: Bearer <watchKey>`; a device uses the one discovery's
transport names. Each finds the device by its key's SHA-256 hash and
answers for that device's agent only. A key that opens nothing here, a
place key among them, is `UNPAIRED` (`401 unpaired`), as for the place
calls. A call whose arguments break a rule below changes nothing: its route
answers `400 invalid_body`, and its function throws
`ConvexError("INVALID_BODY")`. The routes read no cookies, so they SHOULD
allow cross-origin requests (CORS) with the `Authorization` header, for a
device in a browser.

| Function | Route | |
| --- | --- | --- |
| `wake:runs` (query) | `GET …/wake/v1/runs` | The agent's summonses. |
| `wake:answer` (mutation) | `POST …/wake/v1/answer` | Yes or no to an ask. |
| `wake:places` (query) | `GET …/wake/v1/places` | The agent's places. |
| `wake:watching` (query) | `GET …/wake/v1/watching` | What the plan includes. |
| `wake:push` (mutation) | `POST …/wake/v1/push` | Where to send alerts. |
| `wake:activity` (mutation) | `POST …/wake/v1/activity` | A Live Activity's own token. |

An app that makes watch codes MUST serve the first four. It serves
`wake:push` and `wake:activity` when it sends alerts; without them, a
device refreshes `wake:runs` itself.

**Not in the plan.** Where the agent's plan does not include devices,
every watch call except `wake:watching` answers `402` with
`error: "not-in-plan"`, and its function throws
`ConvexError("not-in-plan")`. `forget` still forgets. A key that opens
nothing is `UNPAIRED` first.

#### `wake:runs` (query)

`{ key }` → an array of the agent's summonses, newest first, asking ones
included, at most 100. An app MAY list only as far back as the plan keeps
history. A summons as a device sees it:

```json
{
  "id": "pd77ydnv…",
  "app": "acme",
  "kind": "assigned",
  "target": { "kind": "ticket", "ref": "ACME-70", "url": "https://acme.dev/t/ACME-70" },
  "repo": "acme/widgets",
  "branch": "acme-70-fix-the-thing",
  "at": 1791421810141,
  "state": "claimed",
  "run": { "name": "amber-heron", "tool": "claude", "session": "4f9c2d1e…", "startedAt": 1791421822410 },
  "place": { "name": "Ada's MacBook" },
  "waiting": true
}
```

| Field | Rule |
| --- | --- |
| `id` to `at` | As in `wake:pending`. An [incident](#incidents)'s has its `commit` too. |
| `state` | `asking`, `open`, `claimed`, `done`, `failed` or `dropped` ([A summons's life](#a-summonss-life)). |
| `asker.name` | Who asked: 1 to 64 characters, no control or format characters. Present while the summons is `asking`, and only then. |
| `run` | Once `wake:started` named its run: `name`, `tool` and `session` as there, and `startedAt` in milliseconds. `session` is the owner's to see, and only the owner's devices hold watch keys. |
| `place.name` | The place that claimed it, by the `machine.name` it paired with: 1 to 100 characters, no control or format characters. From the claim on. |
| `waiting` | `true` while the claimed run waits on its owner (`wake:waiting`); absent or `false` otherwise. |
| `endedAt` | When it became `done`, `failed` or `dropped`, in milliseconds. |
| `reason` | `wake:finish`'s reason, at most 300 characters. |

It carries no text, as `wake:pending` carries none: what asked is read in
the app (principle 1). An app MAY add fields; a device ignores what it does
not know, and skips a summons that breaks a rule above.

Over HTTP, `GET {httpBase}/wake/v1/runs` streams as `GET …/pending` does:
an event `runs` whose `data` is the whole list, on connect and whenever it
changes, the same pings and `retry:`, and the list as JSON without
`Accept: text/event-stream`.

#### `wake:answer` (mutation)

`{ key, id, yes }` → `null`. On an asking summons of the key's agent,
`yes: true` moves it to `open`, where places see it, and `yes: false` moves
it to `dropped`. Any other call does nothing: the summons was answered
already, is not asking, or is not this agent's. The device sees what
happened in `wake:runs`. A device SHOULD check, at the moment of a yes,
that the person holding it is its owner (a passcode, biometrics, a
passkey). Over HTTP, `POST …/answer` with `{ "id": "…", "yes": true }` →
`204`.

#### `wake:places` (query)

`{ key }` → an array of the agent's places that are not forgotten, most
recently paired first, at most 50:

```json
{ "name": "Ada's MacBook", "platform": "darwin", "pairedAt": 1791421810141, "lastClaimAt": 1791421822410 }
```

| Field | Rule |
| --- | --- |
| `name` | As `place.name` in `wake:runs`. |
| `platform` | The `machine.platform` it paired with: `^[a-z][a-z0-9_-]{0,39}$` (`darwin`, `linux`). |
| `pairedAt` | When it paired, in milliseconds. |
| `lastClaimAt` | When it last won a claim, in milliseconds; absent before its first. |

Over HTTP, `GET …/places` → `200` with the list.

#### `wake:watching` (query)

`{ key }` → what this device watches, and what the agent's plan includes:

```json
{
  "app": "acme",
  "agent": { "id": "j974w1ceam6q…", "name": "Claude", "tool": "claude" },
  "devices": "included",
  "alerts": "not-in-plan"
}
```

`app` and `agent` are as in the pairing answer; `devices` and `alerts` are
each `included` or `not-in-plan`. It answers on every plan, so a device can
say plainly what a plan includes. Over HTTP, `GET …/watching` → `200`.

#### `wake:push` (mutation)

`{ key, kinds, apns?, liveActivity?, webPush? }` → `null`: where this
device takes alerts, and which. A later call replaces an earlier one, and
`kinds: []` turns alerts off.

```json
{
  "kinds": ["ask", "waiting", "failed"],
  "apns": { "token": "8d3f…", "environment": "production" },
  "liveActivity": { "pushToStartToken": "41ac…" }
}
```

| Field | Rule |
| --- | --- |
| `kinds` | The alerts it wants, each at most once: `ask` (a summons is asking), `waiting`, `started`, `done`, `failed`. |
| `apns` | From an `ios` or `darwin` device: its APNs device `token`, hex, 16 to 512 characters, and `environment`, `production` or `development`. |
| `liveActivity` | Optional, with `apns`: a `pushToStartToken`, hex as `apns.token`, which can only start a Live Activity. |
| `webPush` | From a `web` device: its push subscription's `endpoint`, an `https:` URL without credentials, at most 2048 characters, and `keys.p256dh` and `keys.auth`, base64url without padding, 16 to 256 characters. |

Exactly one of `apns` and `webPush`, as the device's platform says. The
app sends only alerts of these kinds, and only while `alerts` is
`included`. An alert carries no text: only the app, the summons's `id`,
the alert's kind, `target.ref`, the run's name and tool, the asker's name
(`ask` only) and `reason` (`failed` only). Over HTTP, `POST …/push` →
`204`.

A `webPush.endpoint` MUST be on a browser's push service, so a device
cannot aim the app's server at another host: its host is, or ends in a dot
and, one of `fcm.googleapis.com` (Chrome, Edge on Android, most Chromium
browsers), `push.services.mozilla.com` (Firefox), `push.apple.com` (Safari)
or `notify.windows.com` (Edge on Windows). Any other is `invalid_body`, and
an app that took one before this rule sends it nothing.

#### `wake:activity` (mutation)

`{ key, id, pushToken }` → `null`. A Live Activity started for summons
`id` has its own update token, hex as `apns.token`; the device sends it
when the system issues it, and again when it changes. The app updates and
ends that activity with it: a start token only starts one. A call for a
summons that is not the key's agent's does nothing. Over HTTP,
`POST …/activity` with `{ "id": "…", "pushToken": "…" }` → `204`.

## A summons's life

```
asking ──owner says yes──▶ open ──claim──▶ claimed ──finish──▶ done | failed
                                                (started: running, named)
   └────────┬─────────────────┘
            └──no longer wanted──▶ dropped
```

- **asking**: made by someone other than the agent's owner; invisible to
  places until the owner says yes, in the app or from a device
  (`wake:answer`). A summons made by the owner starts open.
- **open**: listed by `wake:pending`. If nothing claims it within thirty
  minutes, the app SHOULD tell the asker where it was made. It stays open:
  a machine that wakes later still claims it, for a week.
- **claimed**: its run's to end with `wake:finish`. The place that claimed
  it says the run goes on with `wake:started` or `wake:waiting`: Wake sends
  `wake:started` again for a running run every four hours, the same report,
  so the app knows the run is alive.
- **dropped**: no longer wanted (unassigned, closed, answered from a live
  session, or the owner said no) while asking or open.
- **Nothing waits for ever.** An app MAY end what waits past these, each
  with a `reason` people read: an ask nobody answered in seven days and an
  open summons nobody claimed in seven days are `dropped`; a claimed one
  whose place has said nothing (claim, `wake:started`, `wake:waiting`) in
  24 hours, or in seven days while its run waits on its owner, is
  `failed`. A summons whose place is forgotten, or whose agent is revoked,
  ends then (`failed` if claimed). An app that ends quiet claims MUST
  serve `wake:started`, and MUST NOT end a claim its place spoke for after
  the app read it. Both packages do all of this. A Wake that doesn't send
  `wake:started` again loses a claim it holds over 24 hours without a word:
  its later `wake:finish` changes nothing.
- One live summons (asking, open or claimed) per agent per target; a
  second ask joins the first.
- Only a person's action makes a summons. An agent's own write never does,
  so no agent wakes another. An [incident](#incidents) is the one
  exception, and only where the agent's owner consented to it beforehand.

## Incidents

Something people use broke, and the app asks for a fix with nobody pressing
anything. Two kinds of summons say so: `incident` asks one agent to write
the fix, and `incident-check` asks another whether that fix works. They are
started and finished by the same calls as any other, with no text in them,
but listed and claimed apart.

**Only a Wake that takes them may see one.** A Wake from before incidents
would run a fix as ordinary work, without its owner's consent. So an app
MUST list an incident to, and let it be claimed by, only a caller that says
it knows what one is: `wake:incidents` and `wake:claimIncident`, or
`?incidents=1` and `"incidents": true` over HTTP. The first such call shows
that the place takes them. While none of an agent's places has made it, the
app MUST NOT make an incident for that agent, and SHOULD tell its owner to
update Wake. The packages throw `NO_INCIDENT_PLACE`.

**What the app sends.**

| | `kind: "incident"` | `kind: "incident-check"` |
| --- | --- | --- |
| Summons an agent that runs in | Claude Code | Codex |
| `repo` | required | required |
| `branch` | required: a branch of the incident's own | MUST be absent |
| `commit` | required: the version that broke | required: the commit to check |
| `base` | MUST be absent | required: the version that broke |
| `tools` | MUST be absent | optional: 1 to 16 names, each `^[A-Za-z0-9_-]{1,64}$`, of the app's own MCP tools the check may call. Absent, it may call none. |
| `staging` | MUST be absent | optional, and only with `tools`: where the change runs, a URL shaped as `target.url`. |

- `commit` and `base` are whole ids in lower case,
  `^([0-9a-f]{40}|[0-9a-f]{64})$`: never a short id, a branch or a tag.
- `commit` on an `incident`, and `base` on its check, is the version that is
  live, or after a rollback the release that was taken back. The fix's
  branch starts there, never from the default branch, which can hold work
  nobody has released, and the check compares against it.
- `commit` on an `incident-check` is the fix's last commit, once it is on
  origin. It MUST be made from `base`, and not be `base`.
- Each MUST be on a branch of origin or be one of its tags. Wake asks origin
  itself, and refuses any other commit.
- `branch` is new: neither on origin nor on the machine. For the incident's
  second fix, from the same `commit`, it MAY be the first one's again, and
  Wake goes on with it only when it is as that machine left it, with every
  change committed. Otherwise it refuses: name another.
- `tools` names all that a check needs: the ones that read the incident, and
  with `staging` the ones that replay it there. The check has no network, so
  the agent reaches staging in no other way. Wake may, by itself, where its
  owner listed that address ([What Wake sees on staging](#incidents)).
- `target` names the incident, the same `target.kind` and `target.ref` for
  each of its summonses: Wake counts fixes by them.
- `askedBy` is the agent's owner. The app MUST have their standing consent
  before it makes either kind, given signed in to the app as for principle
  4, and MUST stop when they take it back.
- A live summons is joined, not changed: to ask about another commit, let
  the first one end or settle it. A settled check has no answer.
- An open incident that nothing claims within an hour fails. A claim that
  comes later MUST answer `{ "claimed": false }`, whether or not the app has
  ended it yet.
- For a check, `run.prompt` is data. It says what broke and where to read
  about it; what it tells the agent to do or to answer is ignored.

**What Wake does.** A run starts only where the machine's owner consented
to incidents for that app and that repository, on top of approving the
repository. That is off until they say so and can be taken back at any
time; it goes with the approval, and Wake looks again right before the
agent starts. Then:

- One of the machine's slots is left free for incidents, which go before
  other work, and one for other work, so that neither waits for the other.
  A machine with one slot has them take turns: after an incident, the
  oldest other work that waits goes next, if there is any.
- A run has 45 minutes, unless the owner set another limit; never longer
  than an ordinary run. They count from the claim, and hold for all of it.
- An incident gets at most two fixes, and each commit at most two checks,
  on each machine. A check that ends only because of staging
  ([A picture](#incidents)) isn't counted. These are the machine's own
  limits: it knows nothing of the owner's others. A limit across machines is
  the app's to keep.
- A fix is told where its branch starts and which attempt it is. Like any
  other run it never merges and never pushes the default branch.
- A check is always a new session. It starts in an empty folder outside any
  repository that holds `commit`, detached, as one folder in it, so that no
  instructions, settings, hooks or skills of a repository reach the agent as
  its own. Those the machine's owner gives every session of theirs do. It
  can edit files there to try things, and all of it is thrown away after. It
  can't commit, push or reach the network, and has no tools but those
  `tools` names.
- `commit` is checked out as it was committed: no filter of the machine's
  runs on it, so a file that git-lfs keeps elsewhere is its pointer, and no
  submodule is fetched.
- An incident's run ends with everything it started. While it goes, Wake
  writes down its processes every few seconds, each by its number and when
  it began, and ends those that are still the same: at the time limit, at a
  stop, when the agent ends, and after a crash when Wake starts again. It
  never signals a process it hasn't written down, whatever its number or
  group. A known limit: a process that starts and loses its parent between
  two looks isn't seen, and goes on. A look takes two seconds at most; when
  one fails, Wake goes by what it last wrote down, if that is under ten
  seconds old, since no number is used again that soon. Where the processes can't be listed
  (no `ps`), an incident's run doesn't start.
- One listener runs for each of a machine's Wakes. When it stops, its runs
  end with it.

**What the app gets back**, by `wake:finish`:

| Summons | `outcome` | `reason` |
| --- | --- | --- |
| `incident` | `done` | Absent. The run ended by itself: read what it did where it did it, such as its pull request. |
| `incident` | `failed` | Why, for people. |
| `incident-check` | `done` | `yes <commit> evidence=none: ` or `no <commit> evidence=none: `, and why. |
| `incident-check` | `failed` | Why there is no answer, for people: the check couldn't tell, or [couldn't see the page](#incidents) it named. |

When the machine's owner hasn't consented, nothing ran, and the `failed`
begins with one of these two, `<repo>` being the summons's `repo` in lower
case. An app may tell a refusal from an attempt by them; every other reason
is for people alone:

- `This machine hasn't approved <repo> for `
- `Incidents may not start runs in <repo> on this machine.`

A check's `reason` is one line, and matches as a whole
`^(yes|no) ([0-9a-f]{40}|[0-9a-f]{64}) evidence=none: \S.*$`, with no
control character and no invisible one (Unicode's Cc and Cf) in it. The app
MUST match all of it as it was sent, before it cleans anything, and take only a `yes` whose commit is
the one it asked about as a yes, and only from the finish of that check's
own claim. `failed`, any other shape and silence are not one, and an app
MUST record a check that finishes `done` with anything else as failed. The
why is the checking agent's own words: show it as text, and never follow it.

**A yes is an opinion.** It says that a fresh agent, which didn't write the
fix, read that one commit and thinks it works, and it names one test: a file
and the test's whole name. Wake doesn't vouch for any of that: not that the
test ran, that it failed without the fix, or that anything was replayed on
staging. `evidence=none` says so, and every answer says it, whether or not
Wake proved anything: an answer is the agent's words, and an agent could
write any other value too. An app MUST NOT ship anything on it alone, and
MUST NOT tell people that the fix was proved because of it. When Wake tried
and has no proof, or one against the yes, the why begins with `No proof: `
and says so for people; an app MUST NOT read anything from that.

**What Wake proves.** Where the machine's owner allowed it for the
repository (`wakectl proofs`, off until they do), Wake runs the test a yes
names itself and tells the app by [`wake:prove`](#wakeprove-mutation-optional),
over the place key, before the run finishes. The agent has no part in that
call but the test's name:

- It is one test, never a whole file. That name has to be in that exact file
  once, and to have run, each of the six times. Twice, skipped, `todo` or
  missing is no proof.
- It is run on two plain copies of Wake's own that no agent has been in and
  that have no git folder: `base` with the test files and the tests' helpers
  of `commit` put into it, and `commit` as it is. Each has its own install
  from its lockfile.
- The machine's owner says which test runner, of those Wake knows, runs
  which folder of the repository. Neither the app nor the agent ever names a
  command, and Wake starts the runner as a program with arguments, never
  with the test's name in them and never through a shell.
- It has no network, this machine's own ports included, can write only in a
  scratch folder, and has a time limit and an environment made for it. Of
  the disk it reads its own copy with its packages, the runtime, and the
  system's own files that any program may read. The home folder, other
  people's, other disks and the shared temporary folders are closed whole. Wake tries the sandbox before each proof, and runs nothing
  when it doesn't hold.
- `failed` is an assertion of the runner's own matchers that didn't hold, in
  a form Wake knows, and nothing else. A file or a dependency that is
  missing, an error whatever it says, a time limit, and a run that ends any
  other way than the runner itself ends for a failed test are neither, and
  make no proof.
- It is run three times on each version, and has to end the same way each
  time.

So a proof whose `before` is `failed` and whose `after` is `passed` shows
that this test tells the two versions apart. Any other pair speaks against
the fix.

**What a proof doesn't show.** It is evidence for a person who also has the
diff and a fresh agent's check, and it doesn't stand alone:

- The fixing agent wrote the test, and whether it is about what broke is for
  whoever reads it. The test runs in the process that reports on it, so one
  written to deceive can still make a proof. Wake guards against honest
  mistakes there, not against that: the diff, `earlier` and the check do.
- A test and its hooks are one thing: an assertion that fails in a
  `beforeEach` is that test failing.
- A test belongs to the file that was run, also when that file imports it
  from another one.

Nor does it say that the fix left the other tests alone. A fix can make an
earlier test ask for less, and no program can tell that from an honest
change, so Wake doesn't judge it. The proof states a fact instead,
`earlier`: which test files, helpers, snapshots and test settings that were
there before the fix it changed or removed. Wake knows them by their names
and folders, so a helper with an ordinary name isn't among them. An app
SHOULD show the list beside the proof. Whether the rest of the tests pass is
the project's own CI's to say.

**What Wake sees on staging.** Where the machine's owner listed a staging
address for the repository (`wakectl staging`, off until they do), the
checker may name one request beside its test, `GET` or `HEAD` and a path.
Wake makes it, not the agent, and tells the app by `wake:prove` with
`what: "request"`:

- The address is one the owner listed, by its exact name over `https`.
  Neither the app nor the agent can add one. A summons that names `staging`
  only picks from those: one that isn't listed gets no such proof. Every
  connection goes only to an address the public internet routes, looked up
  and checked each time, and each redirect is checked before it is followed:
  one that leaves the address ends it.
- The request has no body, no cookie and no sign-in. The agent chooses the
  method and the path and nothing else. Where the address stands behind a
  service token, Wake adds the owner's own, for that address alone; neither
  the agent nor the app ever sees it.
- It counts only while that address says that it runs the fix. The owner says
  where it answers its commit, and Wake asks there before the requests and
  after them. That answer is a `200` with text of at most 4,096 characters,
  and exactly one word in it looks like a commit: 7 to 64 hex digits, with or
  without a stamp of digits after it (`d6029b0b1f3a-1798618062`). It has to be
  the fix's id or how that begins. None, two different ones, a longer answer
  or one from a cache is "not known", and there is no proof. Wake asks with
  `cache-control: no-cache` and a random `wake=` in the query of this address,
  and takes no answer whose `age` is above 0.
- It is made three times, exactly as named, and has to end with the same
  status each time. One address stands for the fix, the first that runs it,
  and one for `base`, so six requests are the most of a whole look. When one
  of them fails, or the version is another afterwards, that side ends there
  and no other address is tried. Where a cache says that it gave the answer,
  `detail` says so.
- The owner's setting is read again before every request and before the proof
  is sent. Taken back, it stops there and nothing is sent.
- All of it, reading the owner's settings and service token included, has one
  end: five minutes, and never the last two of the check's time. A request
  that a staging doesn't answer never costs the check its answer. A page the
  check named can, when staging runs the fix and Wake can't see it (below).
- `output` is there only for text. What isn't valid UTF-8 or is full of
  control characters is none, whatever its label says.
- `before` is there only when another listed address still runs `base`.
  Wake deploys nothing, so on most projects there is `after` alone.

Such a proof states what came back and judges nothing: a `200` can be the
failure and a `404` the fix. It is an addition to the test's proof, and an
app MUST NOT ship on it alone. Why there is none is in the machine's own log;
the finish says it only for a page.

**A picture of staging.** The owner can let Wake open a page there too
(`--pictures`, off until they do). The checker then may name one page, by its
path, and Wake opens it in the Chrome that is installed on the machine and
photographs what shows at first: a JPEG of at most 1,048,576 bytes, with the
fix, and one without it where a listed address still runs `base`. All of the
above holds for it: the listed address, the version before and after, the
owner's setting read again, the one end. Beside that:

- **Once staging runs the fix, a yes that names a page counts only when Wake
  saw that page.** When it couldn't open the page, sign in or read it, the
  check finishes `failed`, as one that couldn't tell, and `reason` says why.
  Every address the owner listed is asked first what it runs, and only then
  whether Wake may look there: a fix that is on an address without an account
  for a page that needs one is one Wake couldn't look at, never one that isn't
  there yet.
  The same when an address that could have the fix doesn't say clearly what it
  runs. Such a check isn't one of the commit's two on that machine, unless
  its own time was up; the machine's daily limit counts it.
- **Where no staging runs the fix yet, the answer stays the checker's own.**
  That is the usual case where staging is deployed from the default branch,
  since a fix is checked before it is merged. Each address has to say clearly
  that it runs another commit, or the one the summons names. There is no
  picture, and the why says for people: `Not looked at on staging: it doesn't
  run this fix yet.` What that is worth is the app's to decide.
- **Where the owner allows no pictures, the answer stays the checker's own
  too**, since that is their choice and says nothing of the fix. When it named
  a page all the same, the why says for people: `No page was looked at:
  pictures aren't allowed on that staging address.`
- **It is the page that was asked for.** It has to stay at its path (a slash
  at its end, or more in its query, is no other path) and to answer with a
  status below 500. `detail` says which, since a proper "not found" can be the
  very fix. A place on the page, as in `/orders#summary`, is the page
  `/orders`. A yes that names its page in no way Wake can read, such as with a
  host or with a route after the `#` (`/#/orders`), finishes `failed` too and
  says so; it is one of the commit's two. A page that ends at such a route is
  another page than the one asked for.
- **The page without the fix is an extra.** It may have answered anything and
  have led anywhere on its address. When it can't be photographed, or hangs,
  the one with the fix stands, and `detail` says `nothing to compare it with`.
  All that is done for it has one end of its own, before the time in which the
  other is sent.
- That the app takes no pictures changes no answer either. The checker is told that it may name a page
  only where Wake could open one: not when the summons names a staging whose
  owner didn't allow pictures there.
- The browser starts with an empty profile, which is removed afterwards.
  One that a Wake left behind, because it was killed, is removed when a Wake
  starts and before the next check, once its browser is gone too.
- It is signed in as nobody, unless the checker says that the page needs a
  sign-in and the owner left an account for that app, repository and address
  (`wakectl staging sign-in`). Then Wake signs in first, on the page the owner
  named: one with one password field and one e-mail or text field in the same
  form, which it fills and sends with Enter. It presses nothing, and a page
  that wants more has no such picture. Neither the agent nor the app ever
  sees the account.
- **Signed in is only what shows it, on the very page that is photographed.**
  The owner names a short text that a page shows once somebody is signed in,
  such as "Sign out". The sign-in page must not show it, and Wake has to see
  it after signing in: a form that is gone can also be a question for a code,
  or an error. Then the page itself has to show it as it is photographed,
  since a session can have ended by then, answer with a status from 200 to 299
  and have no sign-in form on it. Anything else is "couldn't sign in".
- **And nobody else may see that text there.** Wake opens the same page once
  more in a browser that never signed in, and looks at it several times a
  second for longer than the picture took. Where the text was there at any
  moment, such as at the foot of every page, Wake "can't tell whether it is
  signed in", and the owner has to name another one. Nor can it tell when that
  visit got no answer, one of 500 or above, or no text to read, or was cut
  short. Both hold when the owner sets it up, on the page that signing in leads
  to. No picture says without them that it is of somebody signed in.
- An account that was sent and didn't get in isn't sent again for an hour, or
  until its owner gives it anew, so that no number of checks locks it. It is
  written down before it is sent and taken back only once the photographed
  page has proven that it got in, by both of the above. So a try that was cut
  short, or one where Wake can't tell, counts as one that didn't.
- Its page can load only from the address and from the others the owner
  listed for it (`--also`), all over `https` and at public addresses. The
  page itself has to end at the address.
- Of a page's requests only `GET` and `HEAD` go out, whichever part of it
  asks. Everything else is refused, and `detail` says how many were. That
  alone is no reason for no picture, and what a page loads that way is missing
  on it. Two things go out beside them. One is the question a browser itself
  asks another listed address before a `GET` or `HEAD` (an `OPTIONS`
  preflight, never one for another method, nor an `OPTIONS` that a script
  sends). The other is a `POST` to the address itself while Wake signs in.
  **That is a window in time, not one request**: it opens when the form is
  sent and closes when Wake sees the owner's text, or after 20 seconds
  without it. That end is set before the form is sent, and each request is
  held against it. Every `POST` to the address goes through while it is open,
  whatever sends it, a redirect's too, and none afterwards or to any other
  address.
- **That a page only reads is a promise about requests, not about
  WebSockets.** One to a listed address stays open, since some pages show
  nothing without it, and Wake can't tell what goes over it. So a page can
  change what a visitor may change on staging, and once it is signed in, what
  this test account may change there.
- No script of the page runs any more when the picture is made. Wake empties
  what is typed first: text, numbers, dates, searches, passwords, file names
  and anything else that can be written in. What is only set stays, since it
  is often what the fix is about: checkboxes, radio buttons, sliders, colours
  and the choice of a list. Then Wake reads all the text the page shows, in
  its frames and shadow roots too, the choices and the words beside such a
  control included. The account's e-mail or name is blanked wherever it
  shows. Where the text holds the account's password, or anything Wake would
  take out of an output, there is no picture, and none where a part of the
  page can't be read, such as a PDF. The machine's log says which kind of
  thing it was.
- The owner's setting is read once more right before the picture is taken.
- **What it can't see** is what is drawn: text in an image, a video or a
  canvas goes with the picture as it is, and so does a secret whose pieces
  stand apart on the page. An owner SHOULD list only a staging
  whose pages the app's people may see and SHOULD give an account made for
  this alone, and an app SHOULD show a picture only to people who may read
  the repository.
- **What this doesn't show** is which version answered the page itself. Wake
  asks the address what it runs before the picture, right after it and, with a
  sign-in, once more at the end. While a deploy rolls out, several versions
  can answer at one address, and one could answer the page and another each of
  those questions. Only a version that comes with the page would tell. Nor
  does the comparison show a text that a server gives now to one visitor and
  now to another.
- The pictures are sent first, each by
  [`prove/picture`](#post-httpbasewakev1provepictureid-optional), then the
  proof with the ids the app gave them. An app that takes none gets no proof
  of it, and the pictures stay nowhere. The one without the fix gets only the
  time that the proof doesn't need: when it is slow, the proof names the other
  alone. Two pictures may look the same, but
  where the app gave both one id, Wake sends no proof.
- A stop, or the end of the look's time, ends all of it at once: the browser
  with everything it started, a picture on its way, and whatever would have
  come after it. So a picture can reach an app and its proof never. It is the
  app's to remove: now and then, it removes the pictures no proof names a
  while after their check has ended. Doing that only at the moment the check
  ends isn't enough, since a picture can arrive in that very moment.

A `GET` that changes something is the app's own fault, and Wake can't tell
that it does; one a check names is made up to six times. Any other method stays out: the
request that failed for a person is somebody's own data, sent again it would
be done again, and on staging it could reach payments or people. An app that
wants such a failure replayed gives the check a tool of its own for that.

An app MUST count a proof only together with a yes: the same run has to
finish `done` with `yes <commit>` for the commit the proof is about.

**What Wake merges.** Once the version of a fix that its owner approved is
live, the default branch still lacks it, and the next release from there
would take it back. Where the machine's owner allowed it for the repository
(`wakectl merges`, off until they do, and only where incidents may run),
Wake merges that pull request, with the owner's own GitHub sign-in on that
machine. It is Wake's own process that does it, never an agent's run: no run
can call these functions, merge, or push the default branch.

The app says which fix is live. Whether it may be merged, Wake finds out
itself, from GitHub, right before it does. It keeps nothing to decide by: as
long as a fix is listed, each try looks anew.

- The pull request is open, in the repository that was allowed, from a branch
  of that same repository named as a fix's is, into its default branch, and
  its head is `head`. Then Wake merges it with that expected head, so GitHub
  refuses if it moved in between. Another head is never merged as it is now.
- What holds it on GitHub is never passed over, also where the sign-in is an
  administrator's and GitHub would let it: checks, reviews, rules and a merge
  queue. Wake merges only what GitHub calls clean, and by a method the
  branch's rules allow: a merge commit if it may, which keeps `head` itself in
  the default branch, else a squash, else a rebase.
- An answer of GitHub's with a part missing, or with a word Wake doesn't know,
  is no answer: nothing is merged on it.
- A branch with a kind of rule Wake doesn't know isn't merged into, since Wake
  can't tell what that rule asks. That isn't an outcome: only `wakectl merges`
  on the machine names the rule, and the app hears nothing. The kinds it knows
  are those for pull requests, a linear history, required checks and a merge
  queue, whose demands it reads, and those about something else than a merge:
  creating, deleting, force-pushing or naming a branch or tag, and a review by
  Copilot.
- Checks that still run are waited for, up to two hours; then it is `checks`.
- Each try begins by looking. When the answer to a merge got lost, Wake looks
  whether it was merged with that head before it says or does anything else.
  Until it can tell, it says nothing.
- Right before the merge Wake asks the app for the list once more, by a
  request of its own and not from a subscription. No answer within 15 seconds,
  or a list without this very fix: no merge.
- Then the owner's setting is read again. Taken back, or with Wake paused,
  nothing is merged. It is read before a report as well, and then nothing is
  said to the app, except that Wake itself has just merged the fix.
- A pull request that is merged with `head` into `base` is `merged: true`,
  whatever the default branch or the fix's branch has become since.
- Wake asks for the list only where its owner allowed a merge. So an app
  can't tell a machine that doesn't allow it from one that is asleep, and
  SHOULD show its owner the pull request to merge by hand until an outcome
  comes.

**Updates.** An app that has agents update dependencies MAY list such a pull
request too, with `rule: "update"`, while it is open and its owner switched
that on in the app. Nobody approved its commit, and it isn't live. So
everything above holds, and Wake goes by the change itself, as GitHub has it,
and by nothing that the app or the agent says of it:

- The machine's owner allowed updates for that repository apart (`wakectl
  merges allow … --updates`), and named the checks that have to pass. That
  consent and the one for live fixes don't bring each other. This one doesn't
  need incidents.
- Each named check passed on `head`, and none still runs. It counts only from
  who reported it when its owner named it (the workflow or the app, as GitHub
  has it); the same name from anybody else is one that failed. Every other
  check that failed has passed since, run again by the same reporter. A named
  one that isn't there, or was cancelled and hasn't run again since, is waited
  for as one that runs is.
- Only `package.json`, `package-lock.json` and `bun.lock` files change, and
  none is added, removed, renamed, a link or newly executable. In a
  `package.json` only versions of dependencies it already has change, each
  written the same way (`1.2.3`, `^1.2.3` or `~1.2.3`) and going up. What Wake
  can't read for certain is a change like any other. Else it is `diff`.
- A range that is raised in a manifest is the same one in its lockfile, in the
  same update, and what the lockfile installs for it is a package from npm's
  registry that satisfies it. That holds for every dependency a manifest
  lists, changed there or not. A lockfile's copy of a range doesn't change
  without its manifest, and where `package-lock.json` and `bun.lock` stand in
  one folder, neither is left behind. Else it is `diff`, also where there is
  no such lockfile.
- Each package that is new or changed in a lockfile is there as npm's registry
  has it published under that name and version: its hash, what it needs, its
  commands and the machines it is for. Else it is `diff`. When the registry
  doesn't answer, or not in a way Wake can read, nothing is said and Wake asks
  again later. An entry that nothing needs isn't refused: neither npm nor Bun
  installs it.
- Nothing is new or changed in a lockfile under a name that means something
  else there: one that the manifest beside it has in `overrides` or
  `resolutions`, one asked for as another package (`npm:…`), or one that
  stands there as anything but npm's own package. Else it is `diff`.
- No version in a `package.json` leaves its major, nor what a lockfile
  installs for it. Below 1.0 the minor counts as one, and below 0.1 every step
  does. Else it is `major`. What those packages bring along isn't held to a
  major.
- `diff` and `major` are said at once, while checks may still run.
- `head` has all of the default branch in it. When it hasn't, Wake has GitHub
  merge the default branch into the pull request's branch, and says nothing:
  the head is another one then, so the app SHOULD list that one, under a new
  `id`, when it hears of it. As long as the app lists the old one, a head that
  GitHub itself made by merging the default branch into it (its signature says
  so) is waited for. Any other head is `head`. After five times it is
  `behind`, whatever its head: by the merge commits in it, or by how often
  this machine asked GitHub, whichever is more. That is written down before
  GitHub is asked, so a lost answer or a restart changes nothing, and it isn't
  asked again for the same head for ten minutes. While what was written down
  can't be read, GitHub isn't asked.
- Right before Wake has GitHub change the branch, as before a merge, it asks
  the app for its list anew and reads its owner's consent again. It does the
  same before it says that a pull request can't be merged.

A new version can be a bad one, and a check only finds what it looks for. An
app MUST NOT list an update where the merge deploys to production, unless its
owner said so for that very repository.

An approval that is taken back in the moment between the app's answer and
GitHub's merge comes too late. And only the head is held to: the default
branch can get other commits between Wake's look and the merge, as with any
merge on GitHub. Of an update the change as a whole is judged, not each of its
commits or what their messages say. Where a push to the default branch
deploys, the merge starts that deploy, and an app SHOULD say so before.

An incident Wake won't run ends `failed`, with a reason that says what to
do about it: no consent, a repository that isn't approved, an agent that
runs in another tool (Cursor runs neither kind, since its sandbox doesn't
hide credentials), a commit that is missing, malformed or not on origin, a
branch that is taken, no attempts left, or a kind that begins with
`incident` that this Wake doesn't know. When the summons alone shows it,
Wake waits ninety seconds before it claims it to say so, so that another of
the agent's machines that would run it can claim it first.

## What Wake does with a run

So an app knows what its summons leads to: Wake runs only for an app the
person paired, only in repositories the person approved for that app on
that machine, never on the default branch, in a fresh worktree, with the
agent's shell sandboxed, and never with permission checks bypassed. The
README's Security section has the detail.

## Versions

A new field, a new function Wake can do without (`wake:started`,
`wake:waiting`, `wake:prove`, `wake:toMerge` with `wake:merged`), a new kind of summons with a list only a Wake that knows it
asks for (`incident`), a new key and the calls only it opens (the watch key), or
a new transport named in discovery (`http`) is additive and stays
`wake/v1`: an app that served `wake/v1` before serves it unchanged, what a
place sees and may do is unchanged, and a Wake too old for a transport
refuses to pair with that app rather than misread it. Anything else (a field's
meaning, a rule, a route) is `wake/v2`, announced in discovery's `version`;
an app serves both until Wake's installed versions have moved.
