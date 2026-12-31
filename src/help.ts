// `wakectl help`: the commands in groups, with examples. Apart from cli.ts so
// it is tested without running the command line.
import pkg from "../package.json";
import { bold, cyan, dim, pad } from "./ui";

type Entry = { use: string; what: string };

const GROUPS: readonly { title: string; entries: readonly Entry[] }[] = [
  {
    title: "Get started",
    entries: [
      { use: "setup", what: "Everything a first run needs, asked in order" },
      { use: "doctor", what: "What this machine has and lacks, with fixes" },
      { use: "pair <domain> <code>", what: "Pair with an app; your agent gives you the command" },
      {
        use: "  --tool claude|codex|cursor",
        what: "Which tool runs it, when the app could not tell",
      },
      { use: "repos allow <owner/name>", what: "Let an app run in one of your repositories" },
      { use: "install", what: "Start listening now and at every login" },
      { use: "status", what: "What is paired, connected, running and waiting on you" },
      {
        use: "  --json",
        what: "As JSON for a program; status, repos, model, doctor, open and setup take it",
      },
    ],
  },
  {
    title: "Watch",
    entries: [
      { use: "logs [-f]", what: "The listener's log, following it with -f" },
      { use: "open [name]", what: "Back into a run by its name (amber-heron), or list them" },
      { use: "stop <name>", what: "End a run now; its app hears its owner stopped it" },
    ],
  },
  {
    title: "What a run uses (inside its worktree only)",
    entries: [
      { use: "push | fetch", what: "Push the run's branch, or fetch origin, with git hooks off" },
      { use: "gh <pr|issue|run> <verb> …", what: "gh for the run's own repository, nothing else" },
      {
        use: "read <comment url>",
        what: "A GitHub comment of the run's repository, read-only",
      },
    ],
  },
  {
    title: "How runs work",
    entries: [
      {
        use: "incidents [allow|remove <owner/name>]",
        what: "Where an app's incidents may start a run by themselves; nowhere until you say",
      },
      {
        use: "proofs [allow|remove <owner/name>]",
        what: "Where Wake runs a check's test itself, as evidence; nowhere until you say",
      },
      {
        use: "  --test bun|vitest [--in <folder>]",
        what: "With what, and in which folder of the repository",
      },
      {
        use: "staging [allow|remove <owner/name>]",
        what: "Where Wake asks staging about a fix itself, up to six times, and sends the app a piece of the answer; nowhere until you say",
      },
      {
        use: "  --url https://… --commit-at <path>",
        what: "Which address, and where on it the commit it runs is; --access for a service token",
      },
      {
        use: "  --pictures [--also https://…]",
        what: "Let Wake open a page there in this machine's Chrome too, and send the app a picture of it; --also for each other address its pages load from",
      },
      {
        use: "staging sign-in <owner/name>",
        what: 'The test account Wake signs in with for a page there that needs one, asked for unseen; --url https://… --at /login --shows "Sign out"',
      },
      {
        use: "merges [allow|remove <owner/name>]",
        what: "Where Wake merges a fix once the version you approved is live; nowhere until you say. Alone, what became of the last ones",
      },
      {
        use: "  --updates --check <name>",
        what: "Merge an app's dependency updates there instead: versions alone, no new major, and each check you name has to pass",
      },
      { use: "roots [add|remove <folder>]", what: "Where Wake looks for your clones" },
      { use: "mode [headless|herdr]", what: "In the background, or a tab in herdr you can watch" },
      { use: "permissions [mode]", what: "What a run may do unasked: acceptEdits, auto, dontAsk" },
      {
        use: "model [tool] [name] [--effort x]",
        what: "The model each tool runs with, or its own default",
      },
      { use: "allow [rule] [--remove]", what: "Tools a run may use beyond Wake's own" },
      {
        use: "limits [runs 1|2] [stop-after <min>] [per-app <n>]",
        what: "Runs at once, how long one may take, and runs per app a day",
      },
      { use: "trust codex [on|off]", what: "Let Codex runs in herdr skip 'trust this folder?'" },
    ],
  },
  {
    title: "Housekeeping",
    entries: [
      { use: "pause | resume", what: "Stop or go on claiming new work" },
      { use: "prune [--days 7]", what: "Remove run worktrees that are merged, or pushed and idle" },
      { use: "forget <domain>", what: "Unpair its agents, here and on the app" },
      { use: "update", what: "The latest Wake from npm, and the listener onto it" },
      { use: "uninstall", what: "Stop, and do not start at login" },
      { use: "check <domain>", what: "Test an app against the wake/v1 spec" },
    ],
  },
];

export const COMMANDS = [
  "setup",
  "doctor",
  "check",
  "update",
  "pair",
  "forget",
  "install",
  "uninstall",
  "status",
  "logs",
  "open",
  "stop",
  "read",
  "push",
  "fetch",
  "gh",
  "hook",
  "pause",
  "resume",
  "mode",
  "permissions",
  "model",
  "allow",
  "trust",
  "repos",
  "incidents",
  "proofs",
  "staging",
  "merges",
  "roots",
  "limits",
  "prune",
  "listen",
  "help",
];

export function help(): string {
  const width = 34;
  const lines = [
    `${bold("wakectl")} ${dim(`v${pkg.version}`)}  starts your agent when an app hands it work`,
    "",
  ];
  for (const group of GROUPS) {
    lines.push(bold(group.title));
    for (const entry of group.entries) {
      lines.push(`  ${pad(cyan(entry.use), width - 1)} ${dim(entry.what)}`);
    }
    lines.push("");
  }
  lines.push(
    bold("Examples"),
    `  ${dim("$")} wakectl setup`,
    `  ${dim("$")} wakectl pair app.example.com K7QD-2M9X`,
    `  ${dim("$")} wakectl repos allow your-org/your-repo`,
    `  ${dim("$")} wakectl mode herdr`,
    `  ${dim("$")} wakectl model claude opus --effort high`,
    `  ${dim("$")} wakectl allow "Bash(npm test:*)"`,
    "",
    dim("wake is the same command, shorter to type: wake status, wake logs -f."),
    dim("Colour is off when NO_COLOR is set or the output is not a terminal."),
  );
  return lines.join("\n");
}
