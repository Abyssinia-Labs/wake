# Wake for GitHub

Wake's GitHub bridge (WAK-4): it serves [wake/v1](../../docs/spec/wake-v1.md)
on GitHub's behalf, so a person who tracks work in GitHub wakes their coding
agent from an issue or a review, with no other app. Hosted at
`github.wakectl.dev`; self-hostable. MIT.

## What a person does

1. **Installs the GitHub App** on their repositories.
2. **Signs in with GitHub** at `/pair`, picks a tool (Claude Code, Codex,
   Cursor) and runs the `wakectl pair github.wakectl.dev …` command it shows.
3. **Asks**: the label `wake` on an issue, or `/wake` on its own line in an
   issue comment or a pull request review. `wake:codex` / `/wake cursor`
   picks the tool; otherwise the first one they paired runs.
4. **Adds a device**, on Pro: at `/devices`, a code for one of their agents,
   which Wake on a phone, in a browser or on a Mac takes over wake/v1's
   watch calls to list that agent's runs. The same page forgets one.

Their agent starts on their machine, in their clone, on the issue's branch
(`issue-12-…`) or the pull request's own, inside Wake's sandbox. It reads
what was asked with `gh`, never from the summons, and opens a pull request
that `Closes #12`. The issue gets 👀, then one status comment edited as the
run goes: on it as `amber-heron`, then finished or why not.

Only the person who asked is woken, and only on a repository they can push
to. A review on a fork's pull request is refused (the branch isn't theirs to
push). Closing the issue or the pull request, or taking the label off, lets
a waiting summons go.

## How it is built

One Fetch handler (`src/app.ts`), so it runs on Workers, Bun or Node:

- `/api/wake/v1/*`: wake/v1 over HTTP, from
  [`@abyssinia-labs/wake-server`](../../packages/server) on Drizzle.
- `/.well-known/wake`: discovery, `transport: "http"`.
- `/github/webhook`: GitHub's events, checked against the webhook secret
  (`src/webhook.ts`).
- `/`, `/pair`, `/devices`, `/auth/*`: the pages, and signing in with the
  app's own GitHub user authorization. A signed cookie holds the user's id and login;
  nothing else is kept about them.
- Wake's run hooks write the status comment (`src/hooks.ts`), through an
  installation token (`src/github.ts`, the app's JWT signed with Web Crypto).

Agents are `gh-<user id>-<tool>`; owners `gh-<user id>`; the scope is the
installation, so uninstalling the app deletes its summonses.

## Plans

**Free**, for anyone: a label or `/wake` wakes your own agent on your own
machine, on any repository you can push to.

**Pro**, for a personal account, $8 a month or $80 a year, adds devices:
your agents' runs on your phone, in a browser or on your Mac, added at
`/devices` (its watch codes are made only there, and every watch call asks
the plan). Cloud fallback and routing come later (WAK-24). It has nothing
of an organisation's: no policy and no audit.

**Team**, per organisation, adds a policy (which repositories may summon,
and who: anyone who can push, or admins and maintainers only) and an audit
of every run, at `github.wakectl.dev/org/<login>`, for the organisation's
admins (WAK-23). Cloud fallback comes later (WAK-24).

A personal account has the same page, at its own login, for its person:
it shows the plan.

A plan is set by GitHub Marketplace's `marketplace_purchase` events, sent to
`/github/webhook` and signed with the listing's secret
(`MARKETPLACE_WEBHOOK_SECRET`). The listing's name says which: Pro or Team,
and any other paid listing is Team. Until the app can sell there (a verified
publisher, and GitHub asks for about 100 installations), the owner grants
one by hand, Pro to a person's account:

```bash
bunx wrangler d1 execute wake-github --remote --command "INSERT OR REPLACE INTO github_kv (key, value) VALUES ('plan:<account id>', '{\"name\":\"pro\",\"source\":\"granted\"}')"
```

or Team to an organisation's:

```bash
bunx wrangler d1 execute wake-github --remote --command "INSERT OR REPLACE INTO github_kv (key, value) VALUES ('plan:<account id>', '{\"name\":\"team\",\"source\":\"granted\"}')"
```

An account's id is GitHub's (`gh api users/<login> --jq .id`).

## The GitHub App

`github-app.json` is its settings, for GitHub's
[manifest flow](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest):
Issues and Pull requests read and write (reactions, and the status comment
on an issue or a pull request's conversation), Metadata read, and the
organisation's Members read (who is an admin, for the org page); events:
issues, issue comments, pull requests, reviews and review comments. Its
logo is `assets/github-app-logo.png` (512 px, on `#F4EFE4`).

| Setting | Where it comes from |
| --- | --- |
| `GITHUB_APP_ID`, `GITHUB_APP_SLUG` | The app's settings page |
| `GITHUB_PRIVATE_KEY` | A private key generated there (PKCS#1 as GitHub gives it is fine) |
| `GITHUB_WEBHOOK_SECRET` | The webhook secret you set |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | The app's client id and a client secret |
| `SESSION_SECRET` | Any long random string |
| `ORIGIN` | Where it is served |

## Run it

```bash
bun run --cwd apps/github dev
```

with the settings above and `ORIGIN` set to a tunnel GitHub can reach.
Then `wake check <your host>`.

## Release

The hosted bridge keeps its data in Cloudflare D1, and is built on the
`wake-server` in this repository. When `migrations/` has a new file, apply it
**before** you deploy: the new code names columns the old tables don't have,
so deployed first it fails every read and write. The bridge that is still
running doesn't mind the new columns.

1. `bunx wrangler d1 migrations apply wake-github --remote`, in `apps/github`.
   `bunx wrangler d1 migrations list wake-github --remote` shows what is left
   to apply. The next one is `0005_server_0_7.sql`.
2. Deploy.

## Hosting

`createBridge(db, config)` takes any Drizzle Postgres database. Create the
tables with `WAKE_TABLES_SQL` and `GITHUB_TABLES_SQL` (or drizzle-kit, from
`wakePlaces`, `wakeCodes`, `wakeSummonses` and `githubAsks`). On a host with
a request time limit, set `maxStreamMs` under it.
