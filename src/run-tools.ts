// The commands a run may use outside its sandbox, each a fixed shape for
// the run's own repository and branch (the 2026-12-03 review, C3). Raw
// `git push`, `git fetch` and `gh` used to be allowed there by pattern, and
// a pattern let through `git fetch --upload-pack=<command>`, a pre-push
// hook the branch wrote, and `gh pr comment -R other/repo --body-file
// ~/.aws/credentials`. Here the arguments are Wake's: an agent picks only a
// number, a few known flags, and a body from its own worktree or stdin.
import { isBranch } from "./contract";
import type { FenceRecord } from "./run-fence";

export class Refused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Refused";
  }
}

/** Settings no repository may change for a command that runs with the person's sign-in. */
export const SAFE_GIT = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "protocol.ext.allow=never",
];

function gitBase(r: FenceRecord): string[] {
  return [r.git, ...SAFE_GIT, "--git-dir", r.gitDir, "--work-tree", r.cwd];
}

/** The push of one commit, or of the branch as it is, to the run's branch and nowhere else. */
export function pushArgs(r: FenceRecord, commit?: string): string[] {
  if (r.branch.toLowerCase() === r.defaultBranch.toLowerCase()) {
    throw new Refused(`${r.branch} is the default branch; a run never pushes it.`);
  }
  const ref = `refs/heads/${r.branch}`;
  // Not into submodules: git would run there with the settings of whatever
  // repository the run put in the folder. Fetch the same.
  // No --set-upstream: it writes the clone's config, which the next push
  // would then find changed and refuse (run-fence.ts, configHash).
  // No tags and no signing, whatever push.followTags and push.gpgSign say.
  const only = ["--no-recurse-submodules", "--no-follow-tags", "--no-signed"];
  return [...gitBase(r), "push", ...only, "origin", `${commit ?? ref}:${ref}`];
}

export function fetchArgs(r: FenceRecord): string[] {
  return [...gitBase(r), "fetch", "--no-recurse-submodules", "origin", "--prune", "--quiet"];
}

type Verb = {
  /** How many positionals: a number, or the run's branch where `branch` says so. */
  positional: "none" | "number" | "number-or-branch" | "optional-number";
  /** Flags that take a value, with the values each may have. */
  values: Record<string, { test: (value: string) => boolean }>;
  /** Flags that take none. */
  switches: string[];
  /** A body comes with it, from stdin or a file in the worktree. */
  body?: "required" | "optional";
};

const FIELDS = /^[A-Za-z]+(,[A-Za-z]+)*$/;
const JQ = /^[^\n]{1,300}$/;
const COUNT = /^\d{1,4}$/;
const ID = /^\d{1,20}$/;
const TITLE = /^[^\n\0]{1,256}$/;
const READ = { "--json": FIELDS, "--jq": JQ, "-q": JQ };
const LABELS = /^[^\n\0,]{1,50}(,[^\n\0,]{1,50}){0,9}$/;
const PEOPLE = /^@?[A-Za-z0-9][A-Za-z0-9/_-]{0,79}(,@?[A-Za-z0-9][A-Za-z0-9/_-]{0,79}){0,9}$/;
/** A branch of the run's repository, as the summons's branch is checked (contract.ts). */
const BASE = { test: (v: string): boolean => isBranch(v) };

const VERBS: Record<string, Verb> = {
  "pr view": { positional: "number-or-branch", values: READ, switches: ["--comments"] },
  "pr list": {
    positional: "none",
    values: { ...READ, "--limit": COUNT, "--state": /^(open|closed|merged|all)$/ },
    switches: [],
  },
  "pr checks": { positional: "optional-number", values: READ, switches: ["--required"] },
  "pr diff": { positional: "optional-number", values: {}, switches: ["--name-only", "--patch"] },
  "issue view": { positional: "number", values: READ, switches: ["--comments"] },
  "run view": {
    positional: "optional-number",
    values: { ...READ, "--job": ID, "--attempt": COUNT },
    switches: ["--log", "--log-failed", "--verbose"],
  },
  "run list": { positional: "none", values: { ...READ, "--limit": COUNT }, switches: [] },
  "pr create": {
    positional: "none",
    values: {
      "--title": TITLE,
      "--base": BASE,
      "--label": LABELS,
      "--reviewer": PEOPLE,
      "--assignee": PEOPLE,
    },
    switches: ["--draft"],
    body: "required",
  },
  "pr comment": { positional: "number", values: {}, switches: [], body: "required" },
  "pr edit": {
    positional: "number",
    values: {
      "--title": TITLE,
      "--add-label": LABELS,
      "--remove-label": LABELS,
      "--add-reviewer": PEOPLE,
    },
    switches: [],
    body: "optional",
  },
  "issue comment": { positional: "number", values: {}, switches: [], body: "required" },
};

export const GH_VERBS = Object.keys(VERBS);

export type GhCall = {
  args: string[];
  /** Where the body comes from: stdin, a file in the worktree, or none. */
  body: { from: "stdin" } | { from: "file"; path: string } | { from: "text"; text: string } | null;
};

/** `wakectl gh <verb> …` as the gh command it runs, or Refused. */
export function ghCall(r: FenceRecord, argv: readonly string[]): GhCall {
  const [noun, action, ...rest] = argv;
  const name = `${noun ?? ""} ${action ?? ""}`;
  const verb = VERBS[name];
  if (!verb || !r.gh) {
    throw new Refused(`wakectl gh runs only: ${GH_VERBS.join(", ")}.`);
  }
  const flags: string[] = [];
  const positionals: string[] = [];
  let body: GhCall["body"] = null;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i] ?? "";
    const [flag, inline] = arg.startsWith("--") && arg.includes("=") ? arg.split(/=(.*)/s) : [arg];
    if ((flag === "--body-file" || flag === "--body") && verb.body) {
      const value = inline ?? rest[++i];
      if (body) throw new Refused("Give one body: --body or --body-file.");
      if (flag === "--body") {
        if (value === undefined || value.length > 64 * 1024 || value.includes("\0")) {
          throw new Refused("--body takes the text, at most 64 KB.");
        }
        body = { from: "text", text: value };
        continue;
      }
      if (!value) throw new Refused("--body-file takes a file in the worktree, or - for stdin.");
      body = value === "-" ? { from: "stdin" } : { from: "file", path: value };
      continue;
    }
    if (flag && flag in verb.values) {
      const value = inline ?? rest[++i];
      const pattern = verb.values[flag];
      if (value === undefined || !pattern?.test(value))
        throw new Refused(`${flag} has a value Wake doesn't pass on.`);
      flags.push(flag, value);
      continue;
    }
    if (flag && verb.switches.includes(flag) && inline === undefined) {
      flags.push(flag);
      continue;
    }
    if (arg.startsWith("-")) {
      // -R/--repo, --head, --web and the rest are Wake's to set, or nobody's.
      throw new Refused(`${flag} isn't one wakectl gh ${name} passes on.`);
    }
    positionals.push(arg);
  }
  checkPositionals(r, verb, positionals);
  if (verb.body === "required" && !body) {
    throw new Refused(
      "The body comes with --body <text>, or --body-file: a file in the worktree, or - for stdin.",
    );
  }
  if (name === "pr create" && !flags.includes("--title")) {
    throw new Refused("wakectl gh pr create needs --title <title>.");
  }
  // The head is always the run's branch; the base the default one, unless named.
  const own =
    name === "pr create"
      ? ["--head", r.branch, ...(flags.includes("--base") ? [] : ["--base", r.defaultBranch])]
      : [];
  return {
    args: [
      r.gh,
      noun ?? "",
      action ?? "",
      ...positionals,
      ...flags,
      ...own,
      ...(body ? ["--body-file", "-"] : []),
      "--repo",
      r.repo,
    ],
    body,
  };
}

function checkPositionals(r: FenceRecord, verb: Verb, given: string[]): void {
  const number = (v: string | undefined): boolean => v !== undefined && /^\d{1,20}$/.test(v);
  const ok =
    verb.positional === "none"
      ? given.length === 0
      : verb.positional === "number"
        ? given.length === 1 && number(given[0])
        : verb.positional === "optional-number"
          ? given.length === 0 || (given.length === 1 && number(given[0]))
          : given.length === 0 ||
            (given.length === 1 && (number(given[0]) || given[0] === r.branch));
  if (!ok) {
    // A URL or another branch would reach past the run's repository.
    throw new Refused(
      `wakectl gh takes a pull request or issue number of ${r.repo}, nothing else.`,
    );
  }
}

/** A GitHub comment's address, which `wakectl read` reads only in the run's repository. */
export function sameRepo(r: FenceRecord, url: string): boolean {
  const match = url.trim().match(/^https:\/\/github\.com\/([^/]+)\/([^/#?]+)\//);
  return match !== null && `${match[1]}/${match[2]}`.toLowerCase() === r.repo.toLowerCase();
}
