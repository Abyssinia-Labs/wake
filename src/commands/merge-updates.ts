// `wakectl merges allow <owner/name> --updates --check <name>`: where Wake
// merges an app's dependency updates that are safe by their own change
// (merge/updates.ts). A consent of its own: nobody approves such a commit,
// so the owner names here what has to pass instead. It rests on `wakectl
// repos allow` alone, and a live fix's consent neither brings it nor needs it.
import { type Config, changeConfig, repoApproved } from "../config";
import { isCheckName, updateChecks } from "../consent";
import { say } from "../log";
import { confirm, type Io, terminalIo } from "../prompt";
import { bold, dim, mark } from "../ui";
import { approveLine } from "./repos";

/** Where it may, in `wakectl merges`. */
export function updatesLines(config: Config): string[] {
  return Object.entries(config.updates).flatMap(([domain, repos]) => [
    `${bold(domain)} ${dim("dependency updates")}`,
    ...Object.entries(repos).map(
      ([repo, checks]) => `  ${mark.ok()} ${repo} ${dim(`once passed: ${checks.join(", ")}`)}`,
    ),
  ]);
}

/** The config after `repo`'s consent is given or taken back; given again, it is only the checks named now. */
export function nextUpdates(
  config: Config,
  action: "allow" | "remove",
  domain: string,
  repo: string,
  checks: readonly string[],
): Config {
  const name = repo.toLowerCase();
  const { [name]: _gone, ...rest } = config.updates[domain] ?? {};
  if (action === "remove") {
    const { [domain]: _all, ...others } = config.updates;
    return {
      ...config,
      updates: Object.keys(rest).length > 0 ? { ...others, [domain]: rest } : others,
    };
  }
  const bad = checks.find((one) => !isCheckName(one));
  if (checks.length === 0 || bad !== undefined) {
    throw new Error(
      'Name each check that has to pass, as a pull request there shows it: --check "<name>". Without one Wake merges no update.',
    );
  }
  if (!repoApproved(config, domain, name)) {
    throw new Error(`Let it run here first: ${approveLine(domain, name)}`);
  }
  const updates = { ...config.updates, [domain]: { ...rest, [name]: [...new Set(checks)] } };
  return { ...config, updates };
}

/** What its owner says yes to, and what no check here can tell them. */
export const consentLines = (repo: string, checks: readonly string[]): string[] => [
  `Dependency updates in ${repo} will merge with your GitHub sign-in, and nobody looks at them first:`,
  `  · Only once this passed there: ${checks.join(", ")}`,
  "  · Only package.json files and lockfiles change. In a package.json versions only go up, none to",
  "    a new major (below 1.0, a new minor). A lockfile may name nothing from outside npm's registry.",
  "  · It is on top of the default branch as it is then. The rest stays yours, and no run can do it.",
  `${mark.warn()} Wake can't tell a good version from a bad one: a package that somebody took over an hour ago`,
  "  passes too, as do new versions of what your dependencies bring along, new majors among them.",
  "  A minimum age for new releases in your package manager helps.",
  `${mark.warn()} If a push to the default branch deploys, each of these merges starts that deploy.`,
];

/** This command's own terminal, or null where nobody sits at one. */
const ownTerminal = (): Io | null =>
  process.stdin.isTTY && process.stdout.isTTY ? terminalIo() : null;

/**
 * It is the owner's own yes: asked for after what it is a yes to, and kept
 * only then. So a script or a run, which has no terminal, can't give it.
 */
async function saysYes(repo: string, checks: readonly string[], open: typeof ownTerminal) {
  const io = open();
  if (!io) {
    throw new Error(
      "Nothing is changed: this needs a yes from a person, so run it yourself in a terminal.",
    );
  }
  try {
    for (const line of consentLines(repo, checks)) io.say(line);
    return await confirm(io, "Let Wake merge these?", false);
  } finally {
    io.close();
  }
}

export async function mergeUpdates(
  config: Config,
  action: "allow" | "remove",
  domain: string,
  repo: string,
  checks: readonly string[],
  open = ownTerminal,
): Promise<void> {
  const change = () => changeConfig((now) => nextUpdates(now, action, domain, repo, checks));
  const name = bold(repo.toLowerCase());
  if (action === "remove") {
    change();
    return say(
      `${mark.ok()} Wake no longer merges ${bold(domain)}'s dependency updates in ${name}`,
    );
  }
  // Refused, nothing is asked.
  const asked = updateChecks(nextUpdates(config, action, domain, repo, checks), domain, repo) ?? [];
  const stands = updateChecks(config, domain, repo) ?? [];
  if (!Bun.deepEquals([...asked].sort(), [...stands].sort())) {
    if (!(await saysYes(name, asked, open))) return say("Nothing is changed.");
    change();
  }
  say(
    `${mark.ok()} Wake merges a dependency update ${bold(domain)} lists in ${name} once this passed: ${asked.join(", ")}`,
  );
  say(
    dim(
      `  Take it back with wakectl merges remove ${repo.toLowerCase()} --updates --app ${domain}`,
    ),
  );
}
