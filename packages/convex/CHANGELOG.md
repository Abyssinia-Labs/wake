# Changelog

What changed in `@abyssinia-labs/wake-convex`, newest first, for an app
that serves wake/v1 from Convex. What changed in `wakectl` is in
[its own changelog](../../CHANGELOG.md).

## Unreleased

### Added

- **Take a picture of a fix on staging.** Write one `PictureHooks` object and give it to both
  `registerRoutes` and `exposeProve` as `pictures`: `store` keeps each JPEG and answers your id for
  it, `keep` takes the proof that names them (`pictureProofFields`). Take only ids you gave for that
  very check, and now and then remove pictures no proof names a while after their check has ended.
  Without it Wake sends none and nothing changes. That needs the Wake release after 0.8.0.
- **`exposeProve` takes what a fix answers on staging, when you ask for it.** Give it `{ request }`
  as a third argument, and a Wake whose owner listed your staging sends one `GET` or `HEAD` the
  checker named, with the status and the beginning of the answer. Keep it with
  `requestProofFields`. It judges nothing: show it beside the test's proof, and never ship on it
  alone. Without the argument it is refused and nothing changes. That needs the Wake release after
  0.8.0.
- **`exposeMerges` lets Wake merge a fix's pull request once the fix is live.** Export its `toMerge`
  and `merged` in `convex/wake.ts`: you list the owner's fixes that are live, and keep what became
  of each (`mergeOutcome`, `takes`, `settles`). Wake merges at exactly the commit you name, on
  a machine whose owner allowed it. Leave them out and nothing changes. That needs the Wake release
  after 0.8.0.
- **`components.wake.places.ofKey` says which machine a place key is.** For a host whose own `claim`
  or `finish` goes by the machine that called: its id, name, tool and agent. A key that opens
  nothing throws `UNPAIRED`. If you told it from which `lastSeenAt` had changed, use this instead:
  since 0.5.0 that moves at most every five minutes.
- **`wake.migrated(ctx)` says whether `migrate` is done.** Summonses from before the upgrade that end
  by themselves are told to nobody, so let them end first.
- **`lapsed` says that a wait ran out, and which:** `unanswered`, `untaken`, `incidentUntaken`,
  `quiet` or `quietWaiting`, in what `onEnded` gets and in `forSubject` and `forOwner`. Only Wake's
  own clock sets it, so it tells such an end from the owner's no, your `settle` or a run's finish,
  whatever their `reason` says. If your `onEnded` lists its args by hand, use `endedArgs` or add it
  as `v.optional(v.string())`: a later release may add to the five (the type `Lapsed` stays open),
  so treat a value you don't know as "it ended by itself".
- **An entry of `exposeMerges` can be a dependency update.** With `rule: "update"` Wake reads the
  change itself and merges it only when it is versions alone within their major and the checks that
  the machine's owner named passed. `why` can then also be `diff`, `major` or `behind`, so
  `mergeOutcome` has those too. After Wake brought the branch up to date, list its new head under a
  new `id`.

### Changed

- **What a revoked agent or a forgotten place leaves behind ends right after, not in the same
  transaction.** Its keys and codes are refused from that transaction on, as before. `onEnded` hears
  of each end a moment later, so don't read those summonses back in the mutation that revokes.

### Fixed

- **Revoking an agent, forgetting a machine and `deleteScope` work however much there is.** With
  dozens of the largest prompts there, each passed what Convex reads in one transaction and changed
  nothing, so the agent stayed usable. And a machine forgotten with over 100 runs left the
  rest claimed. `migrate` goes by size as well.
- **Work your app itself called `incident` or `incident-check` before 0.6.0 stays ordinary work.**
  It was hidden from every machine and failed after an hour.

## 0.6.0 — 2026-12-30

### Added

- **Ask for a fix when something breaks, and for a check of it.** `summon` takes two new kinds:
  `incident`, which Claude Code works on from `commit`, and `incident-check`, which Codex answers
  with `yes <commit> evidence=none: why`, or the same with `no`, as the summons's `reason`. That is
  an agent's opinion, not proof: never ship on it alone. A check also names the version that broke
  (`base`) and may name the app's `tools` it may call and a `staging` address.
  The new fields are optional, so there is nothing to migrate and an app that sends neither kind
  changes nothing.
- **`exposeApi` returns `incidents`, `claimIncident` and `takesIncidents`: export them to use
  incidents.** Only a Wake that knows to ask its owner's consent calls them; `pending` and `claim`
  never carry an incident, so an older Wake is never handed one. Until an agent has a machine that
  called `takesIncidents`, `summon` throws `NO_INCIDENT_PLACE`. That needs the Wake release after
  0.7.2.
- **`exposeProve` takes what a machine itself saw of a fix's test.** Export
  `prove = exposeProve(components.wake, keep)`, and a Wake whose owner allowed it sends the test
  the checker named, how it ended without the fix and with it, its
  output, and which earlier test files the fix changed (`earlier`). The component checks
  that it goes with that machine's running check and its two commits; your `keep` stores it, with
  `proofFields` as a table's validator and `sameProof` for one sent twice. Count it only with that
  check's yes. Leave it out and nothing changes.

### Changed

- **`summon` keeps the kinds `incident` and `incident-check` for incidents.** If you already used
  either name, it is now refused with `INVALID_SUMMONS` without a `repo` and a whole `commit`; any
  other kind that begins `incident-` or `incident_` is refused too.
- **A summons past its deadline can't be claimed.** A claim ends it, even when the scheduled job
  that would is late.
- **An incident nobody claims within an hour fails, and `settle` never answers a check.** A settled
  check ends `dropped`, and one that finishes without a yes or a no for its commit ends `failed`.

## 0.5.0 — 2026-12-03

### Changed

- **Upgrading from 0.4 takes three steps.** Install 0.5.0 and deploy: Convex adds the new tables
  and indexes, and nothing you store changes shape. Then run `wake.migrate(ctx)` once, and call
  `revokeAgent` again for any agent you revoked under 0.4. Optional: pass `onEnded` to keep your
  own record of a run in step, and `clientIp: trustHeader(...)` behind a proxy that writes the
  caller's address. A host that calls `places.pair`, `devices.watch` or `wire.finish` itself
  reads their new answers (below). Runs over a day need Wake 0.7 on the person's machine, which
  tells the app every four hours that a run is still going.

### Security

- **Pair, watch and forget are rate-limited per address, if you say which header to trust.**
  With `clientIp: trustHeader("cf-connecting-ip")` (a header your own proxy overwrites), one
  address (an IPv6 one by its /64) gets 10 tries a minute (forget: 30), and 30 wrong codes in an
  hour lock it out until the hour is out (forget: 60). A refused try answers
  `429 rate_limited` with `Retry-After`, and costs one mutation that writes nothing. Off by
  default: Convex documents no client address for an HTTP action, and a header a caller can
  write would let it dodge its own limit or spend someone else's. Nothing counts every caller
  together, so no attacker can shut pairing for everyone: put an edge rate limit in front of
  `/wake/v1/*` to bound your bill. Set your own numbers with `limits`, or `limits: false`.
- **An agent holds at most three live pair codes, and three live watch codes.** Making a fourth
  spends the oldest, so a guess has few codes to hit.
- **A revoked agent stays revoked.** `revokeAgent` keeps a row for it, so every place and watch key
  of the agent opens nothing at once, however many places it had; before, a live place past its
  500 oldest rows kept working. Pairing or watching with a code for it answers
  `403 agent_unavailable`, as the spec says. Its waiting summonses are dropped and its running
  ones fail, in batches through the scheduler. Revoking is permanent: use a new agent id to start
  again.
- **Call `revokeAgent` again for agents you revoked before upgrading.** 0.4 kept no revoked row,
  so a new code made for such an agent would still pair. Calling it again is safe.

### Changed

- **`wire.finish` answers whether it ended a run.** True when it did; false, never a throw, for
  another place's summons, one already ended, or no such summons. `exposeApi`'s `finish` still
  answers `null`, as the spec has it; only a host calling `components.wake.wire.finish` itself
  sees the boolean.
- **`summon` refuses a revoked agent.** It throws `AGENT_UNAVAILABLE`, rather than make a summons
  nothing will ever claim.
- **`summon` refuses a branch Wake would drop.** One that starts with `refs/`, is `HEAD`, or has a
  part that starts with a dot or ends in `.lock` is `INVALID_SUMMONS: branch`, instead of a
  summons no machine ever takes.
- **`places.pair` and `devices.watch` answer a refusal instead of throwing `CODE_INVALID`.** They
  answer `{ refused: "code_invalid" }` (or `"agent_unavailable"`, `"rate_limited"`), so the try
  stays counted. Only a host that called them directly, rather than through `registerRoutes`,
  needs to change. Forget is one mutation, `places.forgetKey`.
- **Pairing refuses a platform Wake wouldn't send.** `machine.platform` must match
  `^[a-z][a-z0-9_-]{0,39}$`, as `wake:places` answers it, or pairing answers `400 invalid_body`.
- **`issueCode` and `issueWatchCode` refuse an agent Wake can't pair with.** An agent id outside
  `^[A-Za-z0-9_-]{1,128}$`, or a name over 64 characters or with control characters, throws
  `INVALID_CODE` before a code is made, instead of a code that pairs a place Wake then refuses.

- **A summons's prompt is kept in its own table.** `wake:pending`, `wake:runs`, `forOwner` and
  `forSubject` read summons rows reactively, and a 64 KiB prompt on each could push `forOwner`
  past Convex's 16 MB read limit. Only a winning `wake:claim` reads the prompt now, and it is
  deleted once claimed or ended. Summonses made before this release keep theirs on the row
  until you run `migrate` once (below): `claim` still reads it there, but until then `forOwner`
  can still pass the limit on old rows.
- **Alerts skip a Web Push endpoint off the browsers' push services.** One a device registered
  before this release is never re-checked by `wake:push`, so `alertTargets` leaves it out.
- **`wake:finish`'s reason loses control and format characters.** Your app shows it to people.
- **`wake:push` takes a Web Push endpoint only on a browser's push service.** Google's, Mozilla's,
  Apple's or Microsoft's (`WEB_PUSH_HOSTS`): your server posts to it, so a device can't point it
  at an address inside your network.

- **Nothing waits for ever.** A claimed run with no word from its machine (claim, `wake:started`,
  `wake:waiting`) in 24 hours fails, "No word from the machine in 24 hours." (seven days while it
  waits on its owner). Wake sends `wake:started` again every few hours during a run to keep its
  claim. An ask nobody answers and an open summons nobody claims are dropped after seven days.
  Each summons has one scheduled job at a time (`dueAt`), not a sweep.
- **Forgetting a place fails what it was running.** "The machine was forgotten.": nothing would
  finish it, and it blocked its subject.
- **What is done with is deleted.** Codes an hour after they expire, rate-limit windows when they
  close, forgotten places and devices after 30 days, and summonses 90 days after they end.
- **Lists show the newest first.** `places`, `devices`, `alertTargets` and `wake:places` read only
  live rows, newest first, so a new device always gets alerts and a new machine always shows.

### Added

- **`onEnded` tells you when a summons ends.** Pass `onEnded: internal.tasks.onWakeEnded` to
  `new Wake(...)`: your mutation, with `endedArgs`, runs in the same transaction whenever a
  summons ends, whatever ended it (a run's finish, `settle`, the owner's no, a deadline, a
  forgotten place, a revoked agent), so your own record of it (a task's "live") moves with it.
  If it throws, the end stands, the failure is logged with why, and it is tried again a minute
  on, doubling, five times at most. Summonses made before you pass it take it the next time they
  are asked about.
- **`registerRoutes` takes `devices: false`.** An app that makes no watch codes leaves
  `POST /wake/v1/watch` unmounted, so it answers 404 and `wakectl check` passes without the watch
  calls.
- **`handlePair`, `handleWatch` and `handleForget` are exported.** Mount only the routes you want
  on your own router, instead of copying them off a scratch one.
- **`migrate`: run it once after upgrading from 0.4.** `wake.migrate(ctx)` moves old prompts off
  their rows, so `forOwner` stays under Convex's read limit, and gives rows made before this
  release their deadlines and deletions, a page of 100 at a time through the scheduler. It
  deletes at once what is already past keeping: summonses that ended over 90 days ago, places
  and devices forgotten over 30 days ago, and expired codes. It runs once, and touches only rows
  made before it started; a call while it runs or after it is done answers false, and a call
  after a step died resumes it at that step. Until it runs, old claims stay claimed
  until their subject is asked about again, and old prompts stay on their rows.

### Removed

- **`registerRoutes` takes no `pathPrefix`.** Wake and `wakectl check` look for the routes under
  `/wake/v1` on your `httpBase`, so any other prefix left Wake unable to pair. The routes are
  always there now; an old `pathPrefix` is ignored.

### Fixed

- **`forOwner` reads by state, so dropped summonses never hide what ran.** It read the owner's 500
  newest and filtered in code, so 500 newer dropped ones, or another scope's, left a person's
  runs list empty. It now reads at most `limit` rows a state through an index by owner, scope and
  state.
- **`@abyssinia-labs/wake-convex/test` registers only the component's functions.** In a source
  checkout it took the component's own tests too.
- **A subject's live summons is never lost behind ended ones.** `summon`, `settle` and
  `forSubject` read the live states through their own indexes; before, after 200 ended summonses
  for an agent and a subject the open one went unseen, so a second ask made a second run and
  `settle` missed it. `forSubject` shows an agent's live summons over an ended one changed in the
  same millisecond.
- **Asking again about a live summons writes nothing.** Every `wake:pending` reading it used to
  re-run. A place's `lastSeenAt` moves at most every five minutes and a device's every minute,
  for the same reason.
- **Discovery's `httpBase` loses a trailing slash.** Wake's routes were `//wake/v1/pair`.

## 0.4.0 — 2026-10-24

### Added

- **The component serves wake/v1's calls for devices that watch.** An agent's owner adds a phone or
  a browser with a code `issueWatchCode` makes in your own interface, and the device lists the
  agent's runs and answers asks. `exposeWatchApi` names `wake:runs`, `wake:answer`, `wake:places`,
  `wake:watching`, `wake:push` and `wake:activity`, and `registerRoutes` adds
  `POST /wake/v1/watch`. A place key opens none of these calls, and a watch key none of Wake's.
- **`plan` says what an agent's plan includes.** `exposeWatchApi` reads it from your own tables at
  each call. On a plan without devices, every watch call but `wake:watching` throws
  `ConvexError("not-in-plan")`; without `plan`, everything is included.
- **`wake:waiting`: Wake can say a run waits on its owner.** It's optional, in `exposeApi`. The
  owner's devices see it, and `forSubject` and `forOwner` answer `waiting: true`.
- **`summon` takes `askerName`.** The owner's devices show who asks.
- **`devices`, `forgetDevice` and `alertTargets`.** An agent's devices for its owner to see and
  remove, and which of them want an alert, and how to reach each.

### Changed

- **Pairing takes control characters out of a machine's name.** A device shows the name as it
  reads.

## 0.3.0 — 2026-10-09

### Added

- **`forOwner` lists a person's runs, outside the comments.** Their agents' summonses across
  subjects, newest change first, each with its target and run, in one scope when given: for a runs
  list in your app's top bar.

## 0.2.0 — 2026-10-09

### Added

- **`started`: Wake says a run has started, under a two-word name.** The component keeps the run on
  its summons and `forSubject` returns it, so your app can show the run's name, tool and how to get
  back into it in place of the agent's "on it" comment. It's optional: a Wake that doesn't call it
  still works.

## 0.1.0 — 2026-10-09

### Added

- **The first release: wake/v1 as a Convex component.** Pairing, summonses, and the calls Wake
  makes (`pending`, `claim`, `finish`), given their public names by `exposeApi`.
- **`deleteScope` deletes everything the component keeps for a workspace.**
