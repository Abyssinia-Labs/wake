---
title: Commands
description: Every wake command (wakectl is the same command, longer).
---

:::note[Two names, one command]
`wake` and `wakectl` are the same command: the agent's pairing answer says
`wakectl pair …`, and `wake pair …` does the same. `wake help` prints this
list; `wake --version` the version. Colour is off when `NO_COLOR` is set or
the output isn't a terminal.
:::

## Get started

| Command | Does |
| --- | --- |
| `wake setup` | Everything a first run needs, asked in order. Run again any time. |
| `wake doctor` | What this machine has and lacks, each with its fix. |
| `wake pair <domain> <code> [--tool claude\|codex\|cursor]` | Pair with an app. Your agent gives you this command. `--tool` when the app couldn't tell which tool asked. |
| `wake repos [allow\|remove <owner/name>] [--app <domain>]` | Which repositories each app may run in on this machine. `--app` when more than one app is paired. |
| `wake incidents [allow\|remove <owner/name>] [--app <domain>]` | Where an app's incidents may start a run with nobody asking. Nowhere until you allow it. |
| `wake proofs [allow\|remove <owner/name>] [--test bun\|vitest] [--in <folder>] [--app <domain>]` | Where Wake runs a fix's test itself, without the fix and with it, as evidence for the app. Nowhere until you allow it. |
| `wake staging [allow\|remove <owner/name>] [--url <https://…>] [--commit-at <path>] [--access] [--pictures [--also <https://…>]…] [--app <domain>]` | Which staging Wake asks itself after a fix, with one `GET` or `HEAD` the check names: up to six times, and the app gets a piece of the answer. `--commit-at` answers the one commit it runs; `--access` keeps a Cloudflare Access service token for it. `--pictures` lets Wake also open a page there in this machine's Chrome and send the app a picture of it, and `--also` names each other address its pages load from. The page's requests can only read, but a WebSocket to a listed address stays open, and over it a page can change what it may change on staging. Nowhere until you allow it. |
| `wake staging sign-in <owner/name> --url <https://…> --at </login> --shows "Sign out" [--app <domain>]` | The test account Wake signs in with before a picture of a page there that needs it. Asked for without showing it and tried at once; kept where the place keys are only when it works. `--shows` is a short text that every signed-in page has and no other: Wake counts itself signed in only when the page in the picture shows it, and the same page doesn't to somebody who isn't. |
| `wake merges [allow\|remove <owner/name>] [--app <domain>]` | Where Wake merges an incident's fix once the version you approved is live, at exactly that commit and never past a check or rule. Alone, also what became of the last ones. Nowhere until you allow it. |
| `wake merges [allow\|remove <owner/name>] --updates --check <name>` | Where Wake merges a dependency update an app lists: versions alone, no new major, with their lockfile, on top of the default branch, and once each check you name passed, as reported by who reports it now. A consent of its own, which asks you first in a terminal. |
| `wake install` | Start listening now and at every login (a LaunchAgent). |
| `wake status` | What is paired, connected and running: each run by its name, with its resume line, and the question it waits on in herdr. |

## Watch

| Command | Does |
| --- | --- |
| `wake logs [-f]` | The listener's log; `-f` follows it. |
| `wake open [name]` | Back into a run by the name the app shows (`amber-heron`): its tool, on its session, in its folder. With no name, the recent runs. |
| `wake read <comment url>` | A comment on GitHub (an inline review comment, an issue comment, a review), read-only. Runs use it in place of `gh api`, which they may not run. |

## How runs work

| Command | Does |
| --- | --- |
| `wake mode [headless\|herdr]` | In the background, or a tab in herdr you can watch. |
| `wake permissions [acceptEdits\|auto\|dontAsk]` | What a run may do without asking. |
| `wake model [claude\|codex\|cursor] [name\|default] [--effort level\|default]` | The model, and how hard it thinks, each tool runs with; its own default when unset. See [Which model](/guides/runs/#which-model). |
| `wake allow [rule] [--remove]` | A tool runs may use beyond Wake's own, e.g. `"Bash(make test:*)"`. |
| `wake trust codex [on\|off]` | Let Codex runs in herdr skip "trust this folder?". |

## Housekeeping

| Command | Does |
| --- | --- |
| `wake pause` / `wake resume` | Stop, or go on, claiming new work. A run already going finishes. |
| `wake prune [--days 7]` | Tidy run worktrees now: merged a day ago, or pushed and untouched that long. Never one with uncommitted or unpushed work. |
| `wake forget <domain>` | Unpair an app's agents, here and on the app. |
| `wake update` | Install the newest Wake from npm, restart the listener onto it, and list what changed since your version ([the changelog](/changelog/) has it all). |
| `wake uninstall` | Stop, and don't start at login. Like `install`, it leaves alone a listener an app on your Mac runs as its own login item: start at login is that app's setting. |
| `wake check <domain>` | Test an app against the [wake/v1 spec](/spec/wake-v1/). Pairs nothing, changes nothing. |
