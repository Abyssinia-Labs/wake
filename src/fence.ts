// What a Claude Code run may do, as one settings object passed with
// `--settings` (headless and in herdr alike), with the branch's own settings
// left out by `--setting-sources user`.
//
// Shell commands run in Claude Code's sandbox (Seatbelt on macOS): they may
// write only in the worktree, reach only GitHub and npm, and read nothing in
// the person's home but the worktree, its clone's git folder and the
// toolchains (read-fence.ts), so planted text in a ticket has nothing to
// take and nowhere to send it (the security pass, 2026-10-08; the 2026-12-03
// review, C4). Inside it they run without asking. Pushing, fetching and gh
// cannot run in it (SSH and gh's Keychain token fail there), so Wake's own
// run tools do that outside it, each a fixed command for the run's own
// repository and branch (run-tools.ts): raw git and gh outside the sandbox
// let a pattern through that ran code or posted a secret (the review, C3).
// The deny list is a guardrail, not a wall; branch protection is the wall.
import type { ClaudeRun } from "./claude";
import { type HookCommand, hookCommand } from "./commands/hook";
import { firstOnPath } from "./launchers";

/** The person's other credentials: never read by a run, by any tool. */
export const SECRETS = [
  "~/.ssh",
  "~/.aws",
  "~/.config/gh",
  "~/.gnupg",
  "~/.netrc",
  "~/.npmrc",
  "~/.docker",
  "~/.kube",
  "~/.codex",
  "~/.cursor",
  // The 2026-12-03 review (C4): MCP tokens, other clouds' sign-ins, the vault, history.
  "~/.claude.json",
  "~/.claude/.credentials.json",
  "~/.git-credentials",
  "~/.config/gcloud",
  "~/.azure",
  "~/.pinkvault",
  "~/.zsh_history",
  "~/.bash_history",
  "~/.config/op",
  "~/Library/Keychains",
  "~/Library/Application Support/Wake",
  // Linux (WAK-6): the keyring, and Wake's own folder and log.
  "~/.local/share/keyrings",
  "~/.config/wake",
  "~/.local/state/wake",
];

/** Where sandboxed commands may connect: git hosting and the npm registry. */
export const HOSTS = [
  "github.com",
  "*.github.com",
  "*.githubusercontent.com",
  "registry.npmjs.org",
];

/**
 * Wake's run tools, the only commands that run outside the sandbox. Each
 * checks its own arguments (run-tools.ts), so a rule may allow all of them.
 * `wakectl read` reads a GitHub comment by its address (WAK-19).
 */
const RUN_TOOLS = ["push", "fetch", "gh", "read"];
const OUTSIDE = RUN_TOOLS.flatMap((one) => [
  `wakectl ${one}`,
  `wakectl ${one} *`,
  `wake ${one}`,
  `wake ${one} *`,
]);

function outsideAllowed(): string[] {
  return OUTSIDE.map((one) => `Bash(${one})`);
}

export function claudeAllowed(
  o: Pick<ClaudeRun, "mcpServer" | "mcpRefused" | "defaultBranch" | "extraAllowedTools">,
): string[] {
  // An MCP server of that name that points at another app is never the run's (run.ts).
  const own = o.mcpRefused ? [] : [`mcp__${o.mcpServer}`];
  if (!o.defaultBranch) return own;
  // Reads in the worktree need no rule; edits are kept to it.
  return ["Edit(./**)", ...outsideAllowed(), ...own, ...o.extraAllowedTools];
}

export function claudeDenied(
  defaultBranch?: string,
  o: Pick<ClaudeRun, "mcpServer" | "mcpRefused"> = { mcpServer: "" },
): string[] {
  const fences = [
    ...(o.mcpRefused ? [`mcp__${o.mcpServer}`] : []),
    "Bash(gh pr merge *)",
    "Bash(gh api *)",
    "Bash(gh auth *)",
    "Bash(gh secret *)",
    "Bash(gh gist *)",
    "Bash(gh repo delete *)",
    "Bash(git push --force *)",
    "Bash(git push -f *)",
    "Bash(git push --force-with-lease *)",
    "Bash(git push --mirror *)",
    "Bash(git push --all *)",
    "Bash(git push --delete *)",
    "Bash(git -c *)",
    "Bash(git config *)",
    "Bash(bunx *)",
    "Bash(bun -e *)",
    "Bash(bun --eval *)",
    ...secretReads(),
  ];
  if (defaultBranch) {
    fences.push(
      `Bash(git push origin ${defaultBranch} *)`,
      `Bash(git push origin HEAD:${defaultBranch} *)`,
      `Bash(git push -u origin ${defaultBranch} *)`,
    );
  }
  return fences;
}

/** The whole of a run's settings: permissions and the sandbox. */
export function claudeSettings(
  o: ClaudeRun,
  hook: HookCommand = hookCommand(),
): Record<string, unknown> {
  const signIn = o.signIn ?? {};
  const env = (signIn.env ?? {}) as Record<string, unknown>;
  const path = typeof env.PATH === "string" ? env.PATH : process.env.PATH;
  return {
    // How the person signs in, and nothing else of theirs (claude-user.ts).
    ...signIn,
    // The run's `wakectl` is this Wake, in headless runs and herdr tabs alike (launchers.ts).
    ...(o.bin ? { env: { ...env, PATH: firstOnPath(o.bin, path) } } : {}),
    // Every shell line passes Wake's check first: a run tool's line runs
    // outside the sandbox, shell and all (run-line.ts; the PR 68 review).
    hooks: {
      PreToolUse: [
        { matcher: "Bash", hooks: [{ type: "command", ...hook, onFailure: "block", timeout: 10 }] },
      ],
    },
    permissions: {
      defaultMode: o.permissionMode ?? "acceptEdits",
      allow: claudeAllowed(o),
      deny: claudeDenied(o.defaultBranch, o),
    },
    sandbox: {
      enabled: true,
      // Unsandboxed is never the fallback: no sandbox, no run.
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      // A room has no worktree and no code to run: its shell still asks.
      autoAllowBashIfSandboxed: o.defaultBranch !== undefined,
      excludedCommands: o.defaultBranch ? OUTSIDE : [],
      filesystem: {
        denyRead: [...SECRETS, ...(o.readDenials ?? [])],
        ...(o.writeDenials?.length ? { denyWrite: o.writeDenials } : {}),
      },
      network: { allowedDomains: o.defaultBranch ? HOSTS : [] },
    },
  };
}

/** `Bash(npm test:*)`, as `wakectl allow` keeps it, in Cursor's spelling. */
export function asCursorRule(rule: string): string | null {
  // Cursor matches the command's first word, then its arguments after a colon:
  // Bash(npm test:*) allows `npm test …` and is Shell(npm:test*), not all of npm.
  const bash = rule.match(/^Bash\(([^\s:()]+)((?:\s+[^:()]+)?)(?::\*)?\)$/);
  if (bash?.[1]) {
    const rest = (bash[2] ?? "").trim();
    return rest ? `Shell(${bash[1]}:${rest}*)` : `Shell(${bash[1]})`;
  }
  return /^(Shell|Read|Write|Mcp|WebFetch)\(.+\)$/.test(rule) ? rule : null;
}

/**
 * Cursor's project permissions (.cursor/cli.json). With `--sandbox enabled`,
 * a command off the allow list runs sandboxed without asking: it writes only
 * in the worktree and reaches no network. A command on the list runs outside
 * the sandbox, so the list holds only Wake's run tools (run-tools.ts), which
 * push, fetch and use gh for the run's own repository and branch alone (the
 * 2026-12-03 review, C3). Cursor's sandbox does not hide the
 * person's credentials from a shell command, as Claude Code's does; its
 * network is off, which leaves the app's own tools as the only way out.
 */
export function cursorPermissions(o: ClaudeRun): { allow: string[]; deny: string[] } {
  const mcp = `Mcp(${o.mcpServer}:*)`;
  const own = o.mcpRefused ? [] : [mcp];
  const refused = o.mcpRefused ? [mcp] : [];
  if (!o.defaultBranch) return { allow: own, deny: ["Shell(*)", "Write(**)", ...refused] };
  const extra = o.extraAllowedTools.map(asCursorRule).filter((one): one is string => one !== null);
  return {
    allow: [
      "Read(**)",
      "Write(**)",
      ...RUN_TOOLS.flatMap((one) => [`Shell(wakectl:${one}*)`, `Shell(wake:${one}*)`]),
      ...own,
      ...extra,
    ],
    deny: [
      ...refused,
      "Shell(gh:pr merge*)",
      "Shell(gh:api*)",
      "Shell(gh:auth*)",
      "Shell(git:push --force*)",
      "Shell(git:push -f*)",
      "Shell(git:push --force-with-lease*)",
      "Shell(git:push --mirror*)",
      "Shell(git:-c*)",
      "Shell(git:config*)",
      "Shell(bunx)",
      `Shell(git:push origin ${o.defaultBranch}*)`,
      `Shell(git:push origin HEAD:${o.defaultBranch}*)`,
      `Shell(git:push -u origin ${o.defaultBranch}*)`,
      ...secretReads(),
    ],
  };
}

/** A secret as Read rules: the path itself, a file, and everything under it, a folder. */
function secretReads(): string[] {
  return SECRETS.flatMap((path) => [`Read(${path})`, `Read(${path}/**)`]);
}
