# Wake

Wake starts your coding agent when someone hands it work. Mention your
agent in a comment, or assign it a ticket, in an app that speaks
`wake/v1`, and Wake, running on your Mac or Linux machine,
starts it in the right repository: Claude Code, Codex or Cursor, in the
background or in a [herdr](https://herdr.dev) tab you can watch. The agent
replies, claims the work, writes code and opens a pull request, inside a
sandbox and on its own branch.

Status: early, and in daily use, on macOS and Linux. Docs, and the apps
that support Wake, are at [wakectl.dev](https://wakectl.dev).

## How it works

- Wake keeps a Convex subscription open to each app you pair it with. An
  idle subscription costs nothing, and nothing polls.
- When the app has a summons for your agent, Wake claims it, makes a git
  worktree on the ticket's branch, and starts the agent there. A follow-up
  on the same ticket goes to the same agent: its session, in its worktree.
- The summons carries no text. The agent reads what it was asked over its
  own connection to the app, so the app checks access as on any call.
- Your agent pairs Wake itself: it asks the app for a code and runs
  `wakectl pair <app domain> <code>`, so Wake serves exactly that agent.

## Requirements

macOS or Linux, [Bun](https://bun.sh) 1.3.3 or later, git, and at least
one of Claude Code (`claude`), Codex (`codex`) or Cursor (`cursor-agent`),
signed in (`wakectl doctor` says if one isn't, and a run whose tool is
signed out fails at once with the command that signs it in) and signed in
to the app's MCP server. `gh` for pull requests. On Linux, also
`bubblewrap` and `socat` for Claude Code's sandbox, and a systemd user
session (`loginctl enable-linger $USER` keeps Wake running after you log
out); `wakectl doctor` checks each.

## Using it

```bash
bun add -g @abyssinia-labs/wake
wakectl setup
```

Or without Bun: each release on GitHub has `wakectl` as a single file for
macOS and Linux (`wakectl-darwin-arm64`, `-darwin-x64`, `-linux-x64`,
`-linux-arm64`), each beside its SHA-256. Put it on your PATH as `wakectl`;
`wakectl install` starts the listener from that file, and `wakectl update`
says when a newer one is out, since whatever put it there updates it. The
listener takes the new file up by itself (see [below](#updating)).

The standalone Mac builds use ad hoc signing. You can check a download
before installing it with `codesign --verify --strict --verbose=2 wakectl-darwin-arm64`
and `shasum -a 256 --check wakectl-darwin-arm64.sha256` in the directory
containing both files. For Intel Macs, substitute `x64` for `arm64`.
These builds have no Developer ID signature or Apple notarization.

`wake` is the same command, shorter to type (`wake status`, `wake logs -f`).

<a id="updating"></a>
**Updating.** `wakectl update` installs the newest version from npm and
lists what changed since yours. The listener sees within a minute that its
program was replaced, by `wakectl update`, by an app that carries Wake or by
a new file in its place, and starts again as the new version once nothing is
under way: no run, no merge, no answer still to give to an app. It cuts
nothing off, so a run that waits for you holds it back until you answer, and
until then it goes on claiming work as the version it is. `wakectl status`
and `wakectl doctor` say which version listens and which one waits. A copy
that doesn't answer when asked its version is never taken up. A `wakectl
listen` you started in a terminal, and one from a checkout, stay as they are
until you start them again. Every release's notes are in
[CHANGELOG.md](CHANGELOG.md).

Or from source: clone this repository, then `bun install` and `bun link`,
which puts `wakectl` on your PATH.

Then run **`wakectl setup`**. It checks the machine (Bun, git, gh, which
agents you have), asks where your clones are, pairs your agent, asks which
repositories each app may run in, how runs should open and what they may
do unasked, which model each of your agents runs with, and starts the
listener. Run it again any time; every answer
also has its own command:

1. **Pair.** In Claude Code, Codex or Cursor, with the app's MCP server
   connected, ask your agent to pair Wake. It answers with
   `wakectl pair <app domain> <code>`.
2. **Approve repositories.** `wakectl repos allow your-org/your-repo` lets
   the app run there on this machine. A summons for a repository you
   haven't approved is refused, and the ticket says the command. Setup
   lists first the repositories the app has asked for before, and asks you
   to confirm before approving more than ten at once: approve only what the
   app should work in.
3. **Listen.** `wakectl install` starts the listener now and at every
   login, as a LaunchAgent on macOS (`dev.abyssinia.wake`) or a systemd
   user service on Linux (`wake.service`), with the PATH of the shell you
   ran it from, so it finds your agents, `git` and `gh`. When an app on
   your Mac runs the listener itself, registering `dev.abyssinia.wake` as
   its own login item, `wakectl install` and `uninstall` leave it alone
   and say so: start at login is that app's setting. `wakectl doctor`
   and `setup` count it as installed.
4. **Check.** `wakectl status` shows what is paired, connected and
   running, with the resume line for each run; `wakectl logs -f` follows
   the log; `wakectl doctor` lists anything missing, with its fix.

**Each run has a name**, two words like `amber-heron`, the same in
`wakectl status`, the log, the herdr tab and, when the app supports it,
where you asked. Wake tells such an app the run has started, with its
name, tool and session id, so the agent doesn't comment just to say it is
on it; the app shows it, and shows you how to get back in: `wakectl open
amber-heron` starts the run's tool on its session, in its folder, in your
terminal (`wakectl open` lists recent runs). An app that doesn't support
it gets the agent's comment, as before. A run still going is never started
a second time, since two processes on one session would fight: one in
herdr has its tab brought to the front and herdr opened in your terminal
(from inside herdr, the tab alone), and one going headless is left to
finish, with `wakectl stop amber-heron` to end it.

**How runs start, and what they may do.** `wakectl mode herdr` opens each
run as a tab in herdr's Wake workspace, an interactive session you can watch
and step into (headless when herdr isn't running); `wakectl mode headless`
is the default. `wakectl permissions` picks the permission mode:
`acceptEdits` (the default: anything outside the allowed tools asks, which
in herdr waits for you), `auto` (Claude Code's auto mode, or Cursor's
Auto-review, decides what is safe and asks about the rest), or `dontAsk`
(anything not allowed is denied, so a run never waits; Claude Code only, a
Cursor run keeps to its allowed list and asks).
`wakectl allow "Bash(npm test:*)"` adds a tool to the allowed list, and
`--remove` takes it back. `bypassPermissions` is never offered.

**Which model.** A run uses its tool's own default model unless you pick
one: `wakectl model claude opus --effort high`, `wakectl model codex
gpt-6.1-sol --effort medium`, `wakectl model cursor composer-2.5`. Setup
asks the same once for each tool you've paired, offering Claude Code's
aliases (`opus`, `sonnet`, `fable`, `haiku`, which follow the newest
model), the models Codex lists in `~/.codex`, and those `cursor-agent
models` lists for your account. Cursor's models carry their effort in the
name, so it takes no `--effort`. `default` clears either (`wakectl model
codex default --effort default`), and `wakectl model` alone shows all
three. The choice is yours, on your machine: an app never picks the model.

**Which tool, and where.** A pairing names the tool that runs its agent:
Claude Code, Codex or Cursor (`wakectl pair … --tool codex` when the app
cannot tell: the Codex CLI often reaches an app as ChatGPT). Each run's worktree
sits where its tool keeps its own: Claude Code's in the clone's
`.claude/worktrees`, Cursor's in `~/.cursor/worktrees/<repo>`, Codex's in
`~/.codex/worktrees/wake/<repo>`. A branch an earlier run already has
checked out is carried on in that folder, whichever tool made it, since git
checks a branch out once; a worktree folder you deleted by hand is forgotten
and made again. Interactive Codex asks whether to trust
each new folder; `wakectl trust codex on` has Wake add the run's worktree to
`~/.codex/config.toml` first, marked as Wake's, and the tidy takes it
out again with the worktree. Cursor is started with `--trust` for the run's worktree, in herdr
as headless. Cursor keeps MCP sign-ins per folder, so a run on a new branch
starts signed out of the app: Wake checks first and refuses such a run
rather than start it unable to read the ask, and `wakectl logs` gives the
command that signs that folder in. If an agent in herdr stops on a question before it is ready,
Wake waits for you to answer it in the tab rather than failing the run.

**When a run waits on you.** A run in herdr that stops on a question, a
tool asking permission or a folder to trust, shows it in `wakectl status`
(`waiting for you in herdr`, with the question as its tab shows it), in
`--json` as the run's `waiting`, `{ "since", "what" }`, and in the log;
it clears when the run goes on. The question stays on your machine: an app
that supports it hears only that the run waits, and when it goes on, so it
can tell you. A headless run never waits, since what isn't allowed is
denied rather than asked.

`wakectl stop amber-heron` ends one run now, found by its name, its ticket
or its session id: a headless run's tool is stopped, a run in herdr is
interrupted (Esc) and its tab kept, and the app shows it couldn't finish,
stopped by its owner. `wakectl pause` stops new claims (a run already going
finishes) and `wakectl resume` goes on.

**A follow-up continues the run.** When a ticket is summoned again after a
run on it finished (a question in a comment, say), Wake doesn't start
another agent: it continues the session that answered the last summons, in
the same worktree and under the same name. In herdr it asks the agent still
open in the run's tab; with the tab closed, or headless, it resumes the
session (`claude --resume`, `codex exec resume`, `cursor-agent --resume`).
A new session starts only when there is none to continue, or the last one
finished more than 14 days ago.

**Check tool access before a headless run.** Codex cannot ask you to approve a
tool while Wake runs it in the background. Allow only the tools needed for
your task. If an MCP tool call fails, Wake reports a failed run even when
Codex exits successfully, unless Codex retries that tool successfully on
the same server.

**Incidents: let an app start a fix by itself.** Some apps notice when
something you run breaks, and can ask for a fix with nobody pressing
anything. Your machine refuses that until you allow it, one repository at a
time:

```bash
wakectl repos allow acme/widgets --app acme.dev       # runs may work there
wakectl incidents allow acme/widgets --app acme.dev   # and incidents may start them
wakectl incidents                                     # where they may
wakectl incidents remove acme/widgets --app acme.dev  # take it back
```

Claude Code writes the fix and Codex checks it, so pair both with the app;
Cursor runs neither, since its sandbox doesn't hide your credentials. Codex
needs the app's MCP server in its `config.toml`. From the first repository
you allow:

- One of your two runs at once is kept for incidents and one for other
  work, so neither waits behind the other. With `wakectl limits runs 1`, an
  incident is next instead.
- An incident's run is stopped after 45 minutes (`wakectl limits
  incident-stop-after 30`), and an app starts at most 10 of them a day
  (`incidentRunsPerAppPerDay`), counted apart from its other runs.
- An incident gets two attempts on this machine. A third is refused, and
  the app hears that it needs you. Another machine of yours counts its own.
- The fix starts from the version that broke, which the app names, never
  from the default branch, on a branch nobody else has touched. Like any run
  it opens a pull request and never merges it.
- The check starts fresh, in a folder of its own at the exact commit. It
  can't commit or push, and its folder is thrown away afterwards. Its yes
  or no is a second agent's opinion, and tells the app so. Evidence is
  Wake's own to make, once you let it (below).
- Taking a repository out of `wakectl repos` takes its consent away too.
  Approving it again doesn't bring it back.

Incident runs are always headless, whatever `wakectl mode` says.

**Proofs: let Wake run the fix's test itself.** An agent can say anything,
so a check's yes alone proves nothing. The checker also names the test that
shows the fix, and Wake can run that test itself:

```bash
wakectl proofs allow acme/widgets --test bun                      # or vitest
wakectl proofs allow acme/widgets --test vitest --in packages/web # another runner there
wakectl proofs                                                    # where it may
wakectl proofs remove acme/widgets                                # take it back
```

Wake makes two plain copies no agent has been in: the version that broke,
with the fix's test files put into it, and the fix. It installs each one's
dependencies, runs the file the test is in three times in both, and
compares how that one test ended. The app gets the two commits, what ran,
how each ended and the beginning and end of its output. That proves the fix
only when the test fails on one of the runner's own `expect` matchers every
time without it, and passes every time with it. A test that can't run
without the fix, ends on another error, is skipped, is there twice, ends now
this way and now that, or takes over five minutes makes no proof. The answer
then says why.

- The test runs in Codex's sandbox, without network, this machine's own ports
  included. Your home folder is closed to it whole, and so are other people's,
  other disks, the shared temporary folders and the repository's git folder.
  It reads its own copy with its packages, Bun or Node, and the system files
  that any program may read. It writes only in a folder that goes afterwards,
  and gets none of your environment. Wake tries all of that first and runs
  nothing if it doesn't hold.
- On a Mac, Bun reads no `.env` file in there, and programs a Bun test starts
  get no environment of their own. A test that needs either makes no proof.
- A fix can make an earlier test ask for less, and Wake can't judge that. The
  proof names the test files, helpers, snapshots and test settings from before
  the fix that it changed or removed, for you to read. Your own CI runs the
  rest of the tests.
- You say which runner; neither the app nor the agent names a command.
- It takes from the check's 45 minutes, at most 15 of them, and no tokens.
- What leaves your machine has your folders and anything that looks like a
  credential taken out. The last 50 proofs stay in `proofs.json` in Wake's
  folder, which is also all there is when the app takes no proofs.
- A proof doesn't stand alone. The fixing agent wrote the test, and the proof
  says that it tells the two versions apart, not that it is about what broke.
  It can't rule out a test written to deceive, so read it with the diff and
  the check. An assertion that fails in a test's `beforeEach` counts as that
  test failing, and a test imported from another file as one of the file that
  ran.

**Staging: let Wake look at the fix there.** A check can also name one
request that shows the failure is gone, and Wake makes it itself, on a
staging address you list:

```bash
wakectl staging allow acme/widgets --url https://staging.example.com --commit-at /api/version
wakectl staging                      # which ones
wakectl staging remove acme/widgets  # take it back
```

`--commit-at` is a path there that answers with the commit staging runs, and
Wake tells you at once what it reads there. It asks again before and after
each look, and sends nothing unless staging runs the fix both times. That
answer has to name exactly one commit, whole or its first seven digits or
more:

- Best is a short answer with the commit alone, or the commit and a stamp:
  `d6029b0b1f3a-1798618062`, or `{ "build": "d6029b0b1f3a-1798618062" }`.
- Two different things that could be a commit (the one before it, a
  hash, a time written in digits in a field of its own), none at all, or more
  than 4,096 characters: Wake can't tell, so there is no proof.
- An answer from a cache doesn't count. `cache-control: no-store` there is the
  safe way.

What Wake does there:

- It makes one `GET` or `HEAD` without a body, cookies or a sign-in: three
  times with the fix, and three more where another address still runs the
  broken version, so six at most. On top come the short questions which
  version each address runs. The agent picks the path and nothing else. A
  `GET` that changes something in your app would do so here too.
- It reads your setting again before each request and before it sends
  anything: `wakectl staging remove` stops a look that is under way.
- It goes only to the addresses you list, over `https` and to public internet
  addresses: a staging inside your own network can't be used. A redirect to
  anywhere else ends it.
- The app gets the status and the first 1,000 characters of what came back,
  with anything that looks like a credential taken out. List only a staging
  whose pages the app's people may read.
- List a second address that still runs the released version, and the app
  gets the answer from there too, as before and after. Without one there is
  the fix's answer alone.
- Is it behind Cloudflare Access? Add `--access`: Wake asks for a service
  token's ID and secret without showing them, keeps them where your place
  keys are, and sends them to that address only. `wakectl staging remove`
  forgets them.
- What came back is a fact, not a verdict, and comes on top of the test's
  proof. Preview addresses that change with each deploy can't be listed.

**And a picture, if you want one.** With `--pictures`, a check can also name
one page there. Wake opens it in the Chrome on this machine, in a profile of
its own and signed in as nobody, and sends the app a picture of it: with the
fix, and without it where another listed address still runs the broken
version.

```bash
wakectl staging allow acme/widgets --url https://staging.example.com \
  --commit-at /api/version --pictures --also https://api.example.com
```

- The page can load only from its own address and from each `--also`, by the
  same rules. When it asked for another one, the log names it, so you know
  what to list. The service token goes to the staging address alone.
- Once staging runs the fix, a check that names a page can say yes only when
  Wake saw that page. When it couldn't, or staging doesn't say clearly what it
  runs, the check ends without an answer, the app hears why, and it isn't one
  of the commit's two checks.
- Where the fix runs on an address you list without `--pictures`, the check's
  yes stands, and the app is told that no page was looked at.
- The page has to open at the path the check named and without a server's
  error (a status below 500). The app hears the status, since a "not found"
  can be the fix. The page without the fix may look like anything, and when it
  can't be photographed, the one with the fix is sent alone.
- As long as staging doesn't run the fix, for one because it is deployed from
  `main`, the check's yes stands without a picture. The app is told that
  nobody looked at staging.
- The page's requests can only read: nothing but `GET` and `HEAD` goes out.
  Whatever else it tries is refused, and the picture says how many times. A
  page that loads its content with `POST`, as GraphQL often does, shows
  without it.
- **That is no promise about WebSockets.** One to an address you list stays
  open, since some pages show nothing without it. Over it a page can change
  what a visitor may change on staging, and with a test account (below), a
  page can change what this test account may change on staging.
- What is typed into a field is emptied first, file names included. What is
  only set stays, since a fix is often about it: checkboxes, radio buttons,
  sliders and the choice of a list.
- Then Wake reads all the text on the page, those choices included, and when
  anything on it looks like a credential, or names this machine or your
  account on it, there is no picture; the log says which kind it was. The
  same where a part of the page can't be read, such as a PDF.
- `wakectl staging remove`, stopping the run and the end of its time all count
  up to the last moment: Chrome is closed at once and nothing more is sent.
  The log says so when a picture had already reached the app.
- **Wake can't read what is drawn**: text inside an image, a video or a
  canvas goes along as it is. Use this only for a staging whose pages the
  app's people may see.
- Without Chrome on the machine there is no picture, so a check that names a
  page can't say yes there once staging runs the fix.

**For a page that needs a sign-in**, give Wake an account made for this alone,
on staging only, with nothing real in it:

```bash
wakectl staging sign-in acme/widgets --url https://staging.example.com \
  --at /login --shows "Sign out"
```

- It asks for the e-mail and the password without showing them and tries them
  at once. Only when they work are they kept, where your place keys are, for
  this app, repository and address alone. When they don't, nothing changes.
  The agent and the app never see them. `wakectl staging remove`, or `allow`
  again, forgets them.
- `--shows` is a short text that **every page has once you are signed in, and
  none before**, such as the "Sign out" in its header. Wake looks for it after
  signing in and again on the page it photographs, which also has to open
  normally (a status from 200 to 299). Then it opens the same page in a
  browser that isn't signed in: when the text is there too at any moment, or
  that visit gets no clear answer, Wake can't tell whether it is signed in,
  and there is no picture. Wake tries both when you set it up, on the page
  that signing in leads to.
- After a try that didn't end with such a page, whether staging refused the
  account or Wake couldn't tell, there is none for an hour, so checks can't
  lock it. Giving it anew with `sign-in`
  ends the wait.
- The page at `--at` needs one password field and one e-mail or text field in
  the same form. Wake waits until they are there, fills them and sends them
  with Enter. It presses nothing else, so a sign-in in two steps, with a code
  or with a button first doesn't work.
- The form often asks your backend first: list that address with `--also`.
- From sending the form until Wake sees that text, 20 seconds at most, the
  page may send any `POST` to the staging address itself, and to no other one.
  So an app that signs in at another host, or needs a `POST` before the form,
  has no signed-in picture.
- The e-mail is blanked wherever the page shows it, and a page that shows the
  password isn't photographed. All else the account sees can be in the picture.

**Merges: let Wake merge a fix once it is live.** An app can ship a fix from
its own branch, once you approved it there. Your default branch doesn't have
it then, and the next release from it would take the fix back. Wake can merge
its pull request:

```bash
wakectl merges allow acme/widgets   # its incidents have to be allowed already
wakectl merges                      # where it may, and what became of the last ones
wakectl merges remove acme/widgets  # take it back
```

The app says which commit you approved is live. Wake asks GitHub the rest
itself, with your `gh` sign-in, and merges only when all of it holds:

- The pull request is open, in that repository, from an incident's fix branch
  of the same repository, into the default branch.
- It is at exactly the commit that is live. If anybody pushed to it since, it
  isn't merged.
- GitHub calls it clean. Wake never goes past a check, a review, a rule or a
  merge queue, though GitHub lets an administrator's sign-in do that. A failed
  check holds it even when no rule requires it. Checks that still run are
  waited for, up to two hours.
- The app, asked once more right before the merge, still says so. If it
  doesn't answer, Wake tries again later.

When it can't be merged, the app and `wakectl merges` say why, and the rest is
yours: there is a link to the pull request. When you merge it yourself, or
another machine of yours does, Wake finds it done. When only this machine's
sign-in can't merge it, another machine of yours still can, or this one once
you signed in.

Wake doesn't merge into a branch that has a kind of rule it doesn't know, such
as signed commits or required deployments: it can't tell what that rule asks.
The app hears nothing of that, but `wakectl merges` names the rule, as it says
what else a fix waits for.

- It is Wake's listener that merges, never an agent. No run can do it, and no
  `wakectl` command merges.
- It makes a merge commit where the repository's rules allow one, else a
  squash or a rebase.
- `gh` has to be signed in on this machine by itself: the listener doesn't
  use a `GH_TOKEN` from your shell.
- If a push to the default branch deploys, this merge starts that deploy too.
- It uses no tokens of your agent's plan: about two short requests to GitHub
  and two to the app for each fix, one more a minute at most while its checks
  run, and one or two an hour for one that can't be merged and stays listed.

**Updates: let Wake merge safe dependency updates.** An app can have your agent
update dependencies and list the pull request. Nobody looks at it before the
merge, so this is a consent of its own, and you name what has to pass:

```bash
wakectl merges allow acme/widgets --updates --check web   # once for each check: --check web --check types
wakectl merges remove acme/widgets --updates              # take it back
```

It looks up who reports each check there, says what you are about to allow, and
asks for a yes in a terminal, so run it yourself. That keeps a run out, whose
sandbox can't reach Wake's settings. It doesn't keep out another program that
runs as you: one that can type into a terminal, or change your files, could say
yes too. `acme/widgets` has to be approved (`wakectl repos allow`), and its
incidents don't have to be. Wake reads the change on GitHub itself, whatever
the app or the agent says of it, and merges only when all of it holds, beside
what holds for a fix:

- Each check you named passed, nothing else failed, and nothing still runs. One
  that was cancelled has to run again. A check counts only from who reported it
  when you named it: the workflow or the app that `wakectl merges` shows beside
  it. After you move one, allow it again.
- Only `package.json`, `package-lock.json` and `bun.lock` files change. In a
  `package.json` that is no script, no new or removed dependency and no
  override. pnpm's and Yarn's lockfiles and `npm-shrinkwrap.json` stay yours to
  look at.
- A version raised in a `package.json` is raised in its lockfile too, and what
  that installs for it comes from npm's registry and is one the range asks
  for. Where npm's and Bun's lockfile stand beside each other, both have to
  follow. So a repository without one of those lockfiles is always yours.
- What a lockfile says of each new package is what npm's registry has published
  under that name and version: Wake asks it for every one, with nothing about
  you in it. While it doesn't answer, Wake waits.
- The versions in `package.json` only go up, and none to a new major. Below 1.0
  a new minor counts as one. What they bring along isn't held to that: the
  lockfile can move to other versions of what your dependencies need, also to
  a new major or an older one.
- Nothing changes under a name you gave another meaning: one in `overrides`
  or `resolutions`, or an alias (`npm:…`). An update whose packages carry
  others inside them, or bring an alias along, is yours each time: Tailwind 4
  with npm, for one.
- It has all of your default branch in it. When it hasn't, Wake brings it up to
  date first and waits for the checks to run on that, up to five times from
  each of your machines. The default branch can still move between that look
  and the merge.

Anything else stays yours, and the app and `wakectl merges` say why. Notes for
people in npm's lockfile, such as a licence or a funding address, may change
with a version and aren't looked at. Nor are the single commits and what their
messages say: Wake reads what the change comes to. A repository whose checks
want more in the same pull request, such as a line in a changelog, always
leaves its updates to you, and Wake's own is one.

What this can't tell is whether a new version is a good one: a package that was
taken over an hour ago passes as well as any. A minimum age for new releases
helps there, such as `minimumReleaseAge` in Bun's `bunfig.toml`. Leave a
repository out where the merge deploys to production, unless you want exactly
that.

**Worktrees are tidied.** The listener removes the run worktrees it made
once they are finished with: a day after their branch is merged (squash
merges included, through `gh`), or a week after their last run once
everything in them is pushed. It never removes one with uncommitted
changes or with commits on no remote, one a run is in, or one whose herdr
tab is still open, and git itself refuses to remove a worktree with
changes. `wakectl prune` tidies now and says what it kept and why;
`--days` sets how long a pushed worktree waits.

**Each run's steps** are kept beside the log, in `runs/` in Wake's folder:
a file per run, `<app>.<summons>.ndjson`, one `{ "at", "line" }` a line,
the same lines `wakectl logs` shows for it. They are yours alone, never
sent anywhere, and a run's file goes when Wake forgets the run, after its
last 200.

**For a program.** `wakectl status --json` prints what `status` shows as
JSON: the listener with its `version` (and the `next` one, if another is
installed, and whether it `renews` onto that by itself), each pairing's connection, the runs with their resume commands and any
question they wait on, the approved repositories, those
where incidents may start runs (`incidents`), Wake runs tests itself
(`proofs`), looks at staging (`staging`) and merges a live fix (`merges`), and
the settings. `repos`, `model`,
`doctor` and `open` (the runs this machine remembers, newest first) take
`--json` too, in the forms that change nothing. Each run in `status --json`
and `open --json` carries `url`, the page on the app it was summoned for,
and `herdr`, whether it runs in a herdr tab; a run kept by an older Wake has
neither (`null` in `status`, absent in `open`). `wakectl setup --json`
prints what setup would ask, with today's answers: this machine's checks,
the folders it offers for clones, the clones found there and which apps
asked for each, the run modes and models to choose from, and whether
anything starts the listener at login. A program asks those questions its
own way and gives each answer back through its command (`roots`, `pair`,
`repos allow`, `mode`, `permissions`, `model`, `install`). No key is ever
in any of it.

Place keys live in the macOS Keychain or Linux's Secret Service
(`dev.abyssinia.wake`), never in the config at
`~/Library/Application Support/Wake/config.json` (`~/.config/wake` on
Linux). A Linux machine with no Secret Service (a server, a container)
keeps them in `~/.config/wake/keys.json`, readable by you alone. Its settings:
`roots` (where to look for clones, `~/Projects` by default; `wakectl roots
add ~/code` and `wakectl roots remove` change them), `maxRuns` (2, and
never more), `runTimeoutMinutes` (120) and `runsPerAppPerDay` (30), which
`wakectl limits runs 1`, `wakectl limits stop-after 90` and `wakectl limits
per-app 50` change with no restart, `incidentTimeoutMinutes` (45) and
`incidentRunsPerAppPerDay` (10) for incidents,
`extraAllowedTools` for a run, and `models`, as `wakectl model` sets it.

## What a run does

For a ticket, Wake finds your clone of the repository the app names,
fetches, and makes a worktree on the ticket's branch where its tool keeps
worktrees (above). It starts the agent there with edits accepted and a
fixed tool list: git, Wake's run tools, Bun and the app's MCP server. It may reply,
claim, commit, push its branch and open a pull request, and is told never
to merge, force-push or push the default branch. For a page, it runs in an
empty folder with the app's tools only.

## Security

**Turn on branch protection.** The tool lists and deny lists keep an
honest agent on track; they are not a wall. An agent with a shell can get
around a deny list, and text in a ticket can try to talk it into doing so.
What stops a push to your default branch, or a merge, is GitHub: a ruleset
on the default branch that requires a pull request and lets nobody bypass
it, admins included.

**What a run can reach.** Claude Code runs with Wake's settings only
(`--setting-sources ""`): neither the branch's `.claude` settings and hooks
nor your own `~/.claude/settings.json` are loaded, except how Claude Code
signs in (`apiKeyHelper`), your environment and your plugins, and the agent is
told to read the repository's CLAUDE.md itself. Its shell runs in Claude
Code's sandbox: it writes only in the worktree, connects only to GitHub and
npm, and reads nothing in your home but the worktree, its clone's git
folder and your toolchains (`~/.bun`, `~/.cargo`, `~/.gitconfig` and the
like). Nothing but Wake's own run tools runs outside the sandbox:
`wakectl push` pushes the run's branch, `wakectl fetch` fetches origin, and
`wakectl gh` runs a short list of gh's pull request, issue and run commands
for the run's repository alone, with a body as text or from a file in the
worktree's top folder. A run's `wakectl` is the listener's own: launchers
for it come first on the run's PATH, from Wake's folder, which no run may
write, so an older `wakectl` elsewhere on your PATH never answers. They work only
inside a run's worktree, load nothing the branch ships, turn the clone's
git hooks off, and refuse when the run changed the git settings a push
obeys. A Claude Code run's every shell line passes Wake's check first
(`wakectl hook bash`): one that starts a run tool may carry no `$(…)`,
redirection, pipe or `VAR=value`. A run's shell can't write the clone's git
settings, hooks or default branch, and Wake runs no git of its own in a
clone whose settings that can run a command changed since it first saw it
(`wakectl repos trust-clone <folder>` accepts them). Cursor runs with
`--sandbox enabled`: a command runs sandboxed with no network, except
Wake's run tools. Cursor's sandbox does not hide your credentials from a
shell command, so for a repository where that matters, pair Claude Code or
Codex. A Codex run has no network, reads what a Claude Code run reads, and
can't write git's folder, so Wake finishes its work (below). Wake installs
dependencies with `--ignore-scripts`, and approves a Cursor run's MCP servers
only when the branch lists none of its own.

**How a Codex run's work is committed.** When a change is ready, the run
writes its commit message in `wake-commit.md` in the worktree's top folder.
After the run, Wake commits everything uncommitted in the worktree with that
message, under your git name, pushes the branch and opens the pull request
with the same text (or adds to the one that is open). That includes edits of
your own you left there. Without the file nothing is committed, and neither
is anything from a run that failed. Wake runs outside the sandbox, so it
reads the worktree with a git folder of its own: no hooks, filters, diff
programs or signing, so the commit is unsigned, and `@names` in the message
notify nobody. It refuses the whole change, tells the app why and leaves
it in the worktree when the change:

- touches `.github/workflows`, `.github/actions`, `.gitattributes`,
  `.gitmodules`, a submodule, or a git folder or repository inside the
  worktree (one that git ignores is left out of the commit, not refused);
- has a symbolic link that leads out of the worktree, also through another
  link, or a hard link;
- has what looks like a secret: a file such as `.env` or `id_ed25519`, a
  known token format, a private key, a password in a URL, or a random value
  under a name such as `API_KEY`, in a file, its name or the message. The
  reason never repeats it, and `.env.example` and the like are fine;
- has a file that needs a git filter, such as Git LFS;
- is over 2,000 files, 10 MB in one file or 100 MB in all.

It also refuses when the clone's git settings changed during the run or
include a file of the worktree, when something is staged there, when the
branch had commits GitHub lacked when the run began, when the worktree is on
another branch or in the middle of a merge, when the repository has a
`wake-commit.md` of its own (in any case), or when your git's ignore list
(`core.excludesFile`, `.git/info/exclude`) can't be read. The check for
secrets knows common shapes, not every secret: read the pull request.

Wake pushes that one commit, and nothing else. When the push fails, or the
pull request can't be opened, the run fails and names the commit and why;
`wakectl logs` has the worktree's folder and git's own words. The commit
stays on its branch there, and delivering it is up to you: Wake doesn't try
again, and commits no later Codex run on top of it until you push it or take
it off. A Claude Code or Cursor run on that branch pushes it along with its
own commits. When you stop the run while Wake is at this, it goes no
further, and the app hears what had already gone out.

**Where a run may push.** Before any run's push, `wakectl push` included,
Wake asks GitHub for the default branch and refuses to push that one. It
also refuses when git would push somewhere other than the summons's
repository on GitHub, as a `pushurl` to a fork or an `insteadOf` can make
it, and when the run's branch was deleted or changed on GitHub during the
run. The clone's `origin` has to be a plain GitHub address:
`https://github.com/…` with no name or token in it, `git@github.com:…`, or
`ssh://git@github.com/…`. After you rename or move a repository on GitHub,
give the clone its new address (`git remote set-url origin …`): Wake
compares names, and doesn't follow GitHub's redirects to tell that two are
the same.

**A branch belongs to one repository.** The first run on a branch notes the
repository in the clone's git config, as `branch.<name>.wakeRepository`,
with where the clone pushes when that is elsewhere. When either has changed,
such as after you point `origin` at a fork, no run of any tool starts on
that branch, whether or not it has work left: point `origin` back, or delete
the branch. When the repository only got a new name, take the note off with
`git config --unset branch.<name>.wakeRepository`. A Codex run
is also refused when its branch has no note yet and its worktree already
holds uncommitted files, since Wake can't tell which repository they are
for. Claude Code and Cursor do run there, and leave the branch without a
note until the files are committed or gone.

A clone that fetches from one repository and pushes to another isn't
supported for Codex: its run is refused before it starts, as Wake couldn't
deliver the work. The same goes for an `origin` with more than one address or
with a name or token in it, and for git settings that lead that address
elsewhere, also when they count only in the main checkout (`includeIf`). Wake
settles the address before the run, and fetches and pushes by it.

**A check changes nothing, and takes no orders from what it checks.** The
Codex run that checks an incident's fix has less than any other: no branch,
git's folder read-only, no network, Wake's run tools refusing, nothing
committed or pushed for it after it ends, whatever it leaves, never
`--approve-for-me`, none of the rules that let Codex run a command outside
its sandbox, and every MCP server, connector, plugin, subagent, web search
and browser of your Codex off, but the tools of the app's own that the app
names. It starts outside the change and outside any repository, so an
`AGENTS.md`, a skill or Codex settings in one are files to read and never
its instructions, and the app's own words reach it marked as data. Your own
global Codex instructions (`~/.codex/AGENTS.md`) do reach it, as they reach
every session of yours; your hooks don't run. Its answer is one JSON object,
and Wake reads no yes out of prose. That yes is the agent's opinion, sent as
`evidence=none`: Wake doesn't claim to have seen the test fail or pass. If
Wake can't read which servers your Codex has, it runs no check.

**An incident's commit is taken as it is.** Wake asks origin which branches
and tags it has, and takes only a commit on one of them, by its whole id.
It checks that out with no hook, no submodule and none of your git filters,
so a file you keep in git-lfs is its pointer there.

**One listener, and nothing left behind.** A second `wakectl listen` on the
same settings says which process listens already, and stops. Each headless
run's processes are written down every few seconds while it goes, by number
and starting time. At its time limit, at `wakectl stop` and when the listener
stops, Wake asks them all to end and then kills what is left; what a crashed
listener left going is ended when Wake starts again. Wake never signals a
process it hasn't written down, so one that starts and loses its parent
between two looks goes on. When `ps` fails or takes over two seconds, Wake
goes by what it wrote down in the last ten. Without `ps` at all, it ends
only the agent and its group, and starts no incident's run. A run in herdr
is on your screen, and stays there.

**What an app can claim.** An app names itself when it pairs, and a run
may use the MCP server of that name. So Wake pairs one domain per name,
denies a run an MCP server of its name that points at another host or is a
program on this machine, and
keeps rooms and follow-ups per domain. Each app starts at most 30 runs a
day (`wakectl limits per-app`).

What Wake refuses on its own:

- A repository you haven't approved for the app (`wakectl repos`).
- An incident where you haven't allowed them (`wakectl incidents`), for a
  commit that is on no branch or tag of origin, on a branch that was there
  before and isn't as its own first attempt left it, or past its two
  attempts.
- To run a fix's test itself where you haven't allowed it (`wakectl
  proofs`), or where the sandbox doesn't hold.
- To ask any address for a fix but a staging you listed (`wakectl staging`),
  or that one while it leads into a private network.
- To merge anything but an incident's live fix at exactly its commit, or a
  dependency update that changes versions alone within their major, each where
  you allowed it (`wakectl merges`), and those too while GitHub's checks,
  reviews or rules hold it.
- Any run, while Wake can't read or keep the day's count of them.
- A summons for the default branch in any case (`Main`), for a branch
  checked out in a folder Wake didn't make (your own worktree, say), for a
  local branch Wake didn't make that tracks nothing on origin, or for a
  branch that differs from another only in case.
- A Codex run on a branch that ships its own `.codex` settings.
- Anything from an app that isn't the shape `wake/v1` allows: discovery
  URLs that aren't https (http only for a dev server on this machine),
  an app name that isn't a plain name, unbounded ids, labels or prompts.
- A repository that ships its own `.cursor/cli.json`, or makes `.cursor`
  a link, for a Cursor run. Wake writes Cursor's limits fresh at every run.
- The clone's git hooks, when it makes a worktree.

Two runs on one branch take turns. When a run fails, the ticket says why
only in words written to be shared; paths and command output stay in
`wakectl logs`. Wake's config, state and log are readable by you alone.

## On GitHub

Label an issue `wake`, or write `/wake` in a comment or a review, and your
agent starts on your machine: install
[Wake for GitHub](https://github.com/apps/wake-for-github), pair at
`github.wakectl.dev/pair`, and approve the repository with
`wakectl repos allow <owner/name> --app github.wakectl.dev`. Its code is
[`apps/github`](apps/github).

## For apps: serve wake/v1

Any app can let Wake start its users' agents by serving `wake/v1`:
discovery at `/.well-known/wake`, two HTTP routes (`pair`, `forget`), and
the summonses one of two ways. On Convex, three functions (`wake:pending`,
`wake:claim`, `wake:finish`) plus an optional fourth (`wake:started`), each
called with the place key as an argument. Anywhere else, the same four as
HTTP routes, with the pending list as server-sent events and the place key
as a bearer token (`transport: "http"` in discovery). Wake speaks both.

The spec also has devices that watch: a phone, a browser or a desktop app
the agent's owner adds from your app, which lists the agent's runs and
answers asks. Each holds a watch key, traded at `POST /wake/v1/watch` for a
code your app shows only to its signed-in owner, so nothing a run can reach
can say yes for them. The key opens `wake:runs`, `wake:answer`,
`wake:places`, `wake:watching`, `wake:push` and `wake:activity`, and no
place call; a place key opens none of them. An optional `wake:waiting`
lets Wake say a run waits on its owner. Both packages serve these, and
`wakectl check` probes them.

An app that watches what its users run can ask for a fix by itself: an
`incident` summons with the commit to start from, then an `incident-check`
that comes back with a yes or a no
([Incidents](docs/spec/wake-v1.md#incidents)). An optional `wake:prove`
brings what Wake saw of the fix's test itself, and `wake:toMerge` with
`wake:merged` lets Wake merge a fix once it is live.

- **The spec**: [docs/spec/wake-v1.md](docs/spec/wake-v1.md).
- **On Convex**: [`@abyssinia-labs/wake-convex`](packages/convex) is the
  whole server half as a component. You decide what summons an agent and
  write the prompt.
- **On Postgres, or anything with the Fetch API**:
  [`@abyssinia-labs/wake-server`](packages/server) is the same server half
  over the HTTP transport, with Drizzle.
- **Check it**: `wakectl check <your domain>` probes an app the way Wake
  will, with inputs it must refuse, so it pairs nothing and changes nothing.
  Where the app makes watch codes, it checks that every watch call refuses
  a key that opens nothing, and this machine's own place key when it is
  paired with the app.

## Names

- Packages: `@abyssinia-labs/wake` (the command) and `@abyssinia-labs/wake-convex` (the Convex component), on npm
- Command: `wakectl` (`install`, `status`, `logs`, `open`, `pause`, `pair`, `forget`)
- Homebrew, later: `brew install abyssinia-labs/tap/wake`

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). Report a vulnerability privately,
as [SECURITY.md](SECURITY.md) says, never in an issue.

## License

[MIT](LICENSE) © Abyssinia Labs LLC
