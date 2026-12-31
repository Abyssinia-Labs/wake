# Changelog

What changed in `@abyssinia-labs/wake-server`, newest first, for an app
that serves wake/v1 over HTTP. What changed in `wakectl` is in
[its own changelog](../../CHANGELOG.md).

## Unreleased

### Added

- **Take a picture of a fix on staging: `onPicture` and `onPictureProof`.** With both,
  `POST /wake/v1/prove/picture` is served: the first stores a JPEG and answers your id for it, the
  second keeps the proof that names them. Take only ids you gave for that very check, and now and
  then remove pictures no proof names a while after their check has ended. Without them nothing
  changes. That needs the Wake release after 0.8.0.
- **`onRequestProof` takes what a fix answers on staging.** With it, a Wake whose owner listed your
  staging sends one `GET` or `HEAD` the checker named, with the status and the beginning of the
  answer. Keep it as you keep `onProof`'s, in a table of its own. It judges nothing: show it beside
  the test's proof, and never ship on it alone. Without it nothing changes. That needs the Wake
  release after 0.8.0.
- **`merges` lets Wake merge a fix's pull request once the fix is live.** With it, `GET
  /wake/v1/merges` lists the owner's live fixes as you give them, and `POST /wake/v1/merged` brings
  what became of each, for you to keep (`weight`, `takes`, `settles`). Wake merges at exactly the
  commit you name, on a machine whose owner allowed it. Without it neither route is served. That
  needs the Wake release after 0.8.0.
- **An entry of `merges` can be a dependency update.** With `rule: "update"` Wake reads the change
  itself and merges it only when it is versions alone within their major and the checks that the
  machine's owner named passed. `why` can then also be `diff`, `major` or `behind`. After Wake brought
  the branch up to date, list its new head under a new `id`.

## 0.7.0 — 2026-12-30

### Added

- **Ask for a fix when something breaks, and for a check of it.** `summon` takes two new kinds:
  `incident`, which Claude Code works on from `commit`, and `incident-check`, which Codex answers
  with `yes <commit> evidence=none: why`, or the same with `no`, as the summons's `reason`. That is
  an agent's opinion, not proof: never ship on it alone. A check also names the version that broke
  (`base`) and may name the app's `tools` it may call and a `staging` address.
- **Only a machine whose Wake asks its owner's consent is shown an incident.** The handler lists
  one for `GET pending?incidents=1` and lets it be claimed with `incidents: true`, and in no other
  case. Until an agent has a machine that asked so, `summon` throws `NO_INCIDENT_PLACE`. That
  needs the Wake release after 0.7.2.
- **`onProof` takes what a machine itself saw of a fix's test.** With it, `POST /wake/v1/prove` is
  served, and a Wake whose owner allowed it sends the test the checker named, how it ended without
  the fix and with it, its output, and which earlier test files the fix changed (`earlier`). The package checks that it goes with that machine's running check
  and its two commits; you keep it (`sameProof` tells one sent twice), in
  one statement with the check of the claim: `claimHeld`, from `/drizzle` and `/sqlite`, is that
  condition. Count it only with that
  check's yes. Without `onProof` nothing changes.

### Changed

- **Upgrading from 0.6: add two columns before you deploy.** `wake_summonses` gains `incident` and
  `wake_places` gains `incidents_at`, with two indexes: drizzle-kit finds them, `WAKE_TABLES_SQL`
  run again adds them, and on SQLite and D1 run `WAKE_SQLITE_0_7_UPGRADE` once. The new release
  reads the columns, so it fails without them. A `WakeStore` of your own keeps both, answers
  `summonsesOf` with incidents or without, and adds `staleIncidents`.
- **`summon` keeps the kinds `incident` and `incident-check` for incidents.** If you already used
  either name, it is now refused with `INVALID_SUMMONS` without a `repo` and a whole `commit`; any
  other kind that begins `incident-` or `incident_` is refused too.
- **A summons past its deadline can't be claimed.** `pending` leaves it out and a claim ends it, even
  when your `sweep` hasn't run since.
- **An incident nobody claims within an hour fails, and `settle` never answers a check.** A settled
  check ends `dropped`, and one that finishes without a yes or a no for its commit ends `failed`.

## 0.6.0 — 2026-12-03

### Changed

- **Upgrading from 0.5 takes three steps.** Add the new tables and indexes before you deploy
  (drizzle-kit, `WAKE_TABLES_SQL` again, or `WAKE_SQLITE_0_6_UPGRADE` on SQLite and D1). Deploy,
  then call `wake.sweep()` from a timer every 5 to 15 minutes, such as a cron trigger. A
  `WakeStore` of your own needs the new methods (below). Optional: `hooks.ended` to keep your own
  record of a run in step, and `clientIp: trustHeader(...)` behind a proxy that writes the
  caller's address. Runs over a day need Wake 0.7 on the person's machine, which tells the app
  every four hours that a run is still going.

### Security

- **Pair, watch and forget are rate-limited per address, if you say which header to trust.**
  With `clientIp: trustHeader("cf-connecting-ip")` (or the header your proxy writes; `hops` for
  several proxies that append), one address (an IPv6 one by its /64) gets 10 tries a minute
  (forget: 30), and 30 wrong codes in an hour lock it out until the hour is out (forget: 60).
  Each count is taken before it is judged, in one statement, so tries in parallel can't slip
  past; a refused try is still counted, so it isn't free, but it spends no code. Off by default,
  so a header a caller can forge is never read. Nothing counts every caller together, so no
  attacker can shut pairing for everyone: put an edge rate limit in front of `/wake/v1/*` to
  bound your bill. A revoked agent's code was real, so its `403` is not a wrong try.
- **An agent holds at most three live codes of each kind.** Making a fourth pair or watch code
  spends the oldest, so fewer codes are there to guess.
- **A revoked agent stays revoked.** A code made for it later answers `403 agent_unavailable`, as
  the spec says, and spends the code; its place and watch keys open nothing, even one paired while
  the revoke ran. Revoking is permanent.
- **Web Push goes only to the browsers' push services.** `wake:push` refuses an endpoint off
  Google's, Mozilla's, Apple's or Microsoft's push hosts, so a device can't have your server post
  anywhere it likes.

### Added

- **`hooks.ended` hears every end of a summons.** A finish, `settle`, the owner's no, a deadline,
  a forgotten place or a revoke: keep your own record of the summons (a task's "live") in step
  there. `hooks.finished` still hears only claimed runs.
- **`wake.sweep()`: nothing waits for ever, and old rows are deleted.** Call it from a timer every
  5 to 15 minutes. A claimed run with no word from its machine in 24 hours (7 days while it waits
  on its owner) fails with a reason; an ask nobody answered and an open summons nobody took in 7
  days are dropped; codes, rate-limit windows, places and devices forgotten 30 days ago, and
  summonses ended 90 days ago are deleted. Each call reads at most 100 rows of each kind, only
  rows that are due, and a run waiting on its owner is never read for the day's lease. A run
  that reports while the sweep is reading it keeps its claim. Wake sends `wake:started` again
  every few hours during a run to keep its claim.
- **Alerts skip a Web Push endpoint off the browsers' push services.** One a device registered
  before this release is never re-checked by `wake:push`, so `alertTargets` leaves it out.
- **`wakeHandler(wake, { devices: false })` serves none of the watch routes.** An app that makes
  no watch codes answers 404 for them, as the spec says, and `wakectl check` sees devices aren't
  served.

### Changed

- **`finish` answers whether it ended a run.** `wake.finish(...)` resolves true when it did, and
  false, never a throw, for another place's summons, one already ended, or no such summons. The
  route still answers `204`.
- **`summon` refuses a revoked agent.** It throws `AGENT_UNAVAILABLE`, rather than make a summons
  nothing will ever claim.
- **`summon` refuses a branch Wake would drop.** One that starts with `refs/`, is `HEAD`, or has a
  part that starts with a dot or ends in `.lock` is `INVALID_SUMMONS`, instead of a summons no
  machine ever takes.
- **New tables and indexes: migrate before you deploy.** `wake_limits` and `wake_revoked` are new,
  with indexes for the sweep and the live reads; no columns change. drizzle-kit finds them,
  `WAKE_TABLES_SQL` run again adds them, and on SQLite `WAKE_SQLITE_0_6_UPGRADE` does (safe to run
  twice). Rows you have need nothing.
- **A `WakeStore` of your own needs new methods.** `spendOldCodes`, `revoke`, `isRevoked`,
  `limitCount`, `limitHit`, `sweepDelete`, `liveAbout`, `claimedBy`, `staleSummonses`,
  `placesByIds`, `promptOf` and `deviceById`. `placesOf` and `devicesOf` now answer only what isn't
  forgotten, newest first, and `summonsesAbout` the newest 200.
- **`SummonsRow.prompt` is optional: reads leave the prompt out.** Only the winning claim reads it,
  so the pending list, a device's runs and a person's runs list never load up to 64 KiB a row. A
  `finished` or `started` hook no longer sees it.
- **Asking again about a live summons writes nothing.** Only the owner's ask that opens a waiting
  one changes it, so open streams aren't sent the same list again.
- **A place's last sight is written at most every five minutes.** Wake's calls during a run no
  longer rewrite the place row each time.
- **Pairing refuses a platform Wake wouldn't send, and `issueCode` an agent Wake couldn't pair
  with.** A platform must match `^[a-z][a-z0-9_-]{0,39}$`; an agent's id and name must be the
  spec's, or `issueCode` throws `INVALID_BODY` before a code is spent.

### Fixed

- **`forOwner` leaves out dropped summonses and other scopes in the database.** It read the
  owner's 500 newest and filtered them, so 500 newer dropped ones, or another scope's, left a
  person's runs list empty. A custom `WakeStore`'s `summonsesOwnedBy` takes `scope` and leaves
  out the dropped.
- **A claimed summons whose machine died no longer blocks its subject for good.** The next ask
  about it fails the quiet claim and makes a new summons; forgetting the place fails what it was
  running.
- **A subject with a long history still finds its live summons.** `summon`, `settle` and
  `forSubject` read the live ones by index instead of the first 500 rows, and `forSubject` shows
  the live one even when an ended one changed in the same millisecond.
- **An agent's newest places and devices are listed.** `places`, `wake:places`, `devices` and
  `alertTargets` read those not forgotten, newest first, instead of the first 100 ever made.
- **A finish's reason loses control and format characters.** People read it as Wake wrote it.
- **`discovery` drops a trailing slash from `httpBase`.** Wake no longer calls `//wake/v1/pair`.

## 0.5.0 — 2026-10-24

### Added

- **The server serves wake/v1's calls for devices that watch.** An agent's owner adds a phone or a
  browser with a code `issueWatchCode` makes in your own interface, and the device lists the
  agent's runs and answers asks. `wakeHandler` serves `POST /wake/v1/watch` and the watch routes
  (`runs`, as server-sent events like `pending`, `answer`, `places`, `watching`, `push`,
  `activity`), with CORS for a browser. A place key opens none of them, and a watch key none of
  Wake's.
- **`plan` says what an agent's plan includes.** It is asked at each watch call. On a plan without
  devices, every watch route but `watching` answers `402 not-in-plan`; without `plan`, everything
  is included.
- **`POST /wake/v1/waiting`: Wake can say a run waits on its owner.** The owner's devices see it,
  and `forSubject`, `forOwner` and `forScope` answer `waiting: true`.
- **`summon` takes `askerName`.** The owner's devices show who asks.
- **`devices`, `forgetDevice` and `alertTargets`.** An agent's devices for its owner to see and
  remove, and which of them want an alert, and how to reach each.

### Changed

- **New tables and columns: migrate before you deploy.** `wake_watch_codes` and
  `wake_devices` are new, and `wake_places.last_claim_at`, `wake_summonses.asker_name` and
  `wake_summonses.waiting` are added. drizzle-kit finds them, `WAKE_TABLES_SQL` run again adds
  them, and on SQLite `WAKE_SQLITE_DEVICES_UPGRADE` does, once.
- **A `WakeStore` of your own needs the device methods.** `insertWatchCode`, `useWatchCode`,
  `insertDevice`, `deviceByKeyHash`, `devicesOf`, `patchDevice` and `latestOf`.
- **Pairing takes control characters out of a machine's name.** A device shows the name as it
  reads.

## 0.4.0 — 2026-10-12

### Added

- **`forScope` lists the runs in a scope, newest change first.** For an organisation's audit of its
  runs.

## 0.3.0 — 2026-10-11

### Added

- **SQLite and Cloudflare D1.** `@abyssinia-labs/wake-server/sqlite` has the tables for SQLite and a
  store over any async Drizzle SQLite driver, D1 and libSQL among them. Each change of state is one
  conditional update, as on Postgres, so two claims can't both win. On a Worker, a summons reaches
  an open stream on its next read, within `pollMs`.

## 0.2.0 — 2026-10-10

### Added

- **Run hooks: `started` and `finished`.** Pass `hooks` to hear when a run starts and ends, to update
  a status of your own as it goes.

## 0.1.0 — 2026-10-10

### Added

- **The first release: wake/v1 over HTTP, for any TypeScript app.** Fetch-API handlers
  (`wakeHandler`), storage behind a small interface, and Postgres through Drizzle. The thirty-minute
  notice is worked out on read, so no scheduler is needed, and the pending stream sends a change
  made in its process at once.
