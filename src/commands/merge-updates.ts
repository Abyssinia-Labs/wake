// `wakectl merges allow <owner/name> --updates --check <name>`: where Wake
// merges an app's dependency updates that are safe by their own change
// (merge/updates.ts). A consent of its own: nobody approves such a commit,
// so the owner names here what has to pass instead. It rests on `wakectl
// repos allow` alone, and a live fix's consent neither brings it nor needs it.
import { type Config, changeConfig, paths, repoApproved } from "../config";
import { isCheckName, type NamedCheck, updateChecks } from "../consent";
import { say } from "../log";
import { namedChecks } from "../merge/check-source";
import { ghIn } from "../merge/gh";
import { confirm, type Io, terminalIo } from "../prompt";
import { bold, dim, mark } from "../ui";
import { approveLine } from "./repos";

/** A check and who has to report it, as the owner reads it. */
const saidOf = (checks: readonly NamedCheck[]): string =>
  checks.map((one) => `${one.name} (${one.from.name})`).join(", ");

/** Where it may, in `wakectl merges`. */
export function updatesLines(config: Config): string[] {
  return Object.entries(config.updates).flatMap(([domain, repos]) => [
    `${bold(domain)} ${dim("dependency updates")}`,
    ...Object.entries(repos).map(
      ([repo, checks]) => `  ${mark.ok()} ${repo} ${dim(`once passed: ${saidOf(checks)}`)}`,
    ),
  ]);
}

/** What can be allowed at all, before anybody is asked. */
function mayAllow(config: Config, domain: string, repo: string, names: readonly string[]): void {
  if (names.length === 0 || !names.every(isCheckName)) {
    throw new Error(
      'Name each check that has to pass, as a pull request there shows it: --check "<name>". Without one Wake merges no update.',
    );
  }
  if (!repoApproved(config, domain, repo)) {
    throw new Error(`Let it run here first: ${approveLine(domain, repo)}`);
  }
}

/** The config after `repo`'s consent is given or taken back; given again, it is only the checks named now. */
export function nextUpdates(
  config: Config,
  action: "allow" | "remove",
  domain: string,
  repo: string,
  checks: readonly NamedCheck[],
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
  mayAllow(
    config,
    domain,
    name,
    checks.map((one) => one.name),
  );
  const updates = { ...config.updates, [domain]: { ...rest, [name]: [...checks] } };
  return { ...config, updates };
}

/** What its owner says yes to, and what no check here can tell them. */
export const consentLines = (repo: string, checks: readonly NamedCheck[]): string[] => [
  `Dependency updates in ${repo} will merge with your GitHub sign-in, and nobody looks at them first:`,
  `  · Only once this passed there: ${saidOf(checks)}`,
  "    A check of that name from anybody else holds it.",
  "  · Only package.json, package-lock.json and bun.lock files change. In a package.json versions only",
  "    go up, none to a new major (below 1.0, a new minor), and its lockfile goes along. What that",
  "    says of a package is what npm's registry has published.",
  "  · It is on top of the default branch as it is then. The rest stays yours, and no run can do it.",
  `${mark.warn()} Wake can't tell a good version from a bad one: a package that somebody took over an hour ago`,
  "  passes too, as does any version of what your dependencies bring along, new majors among them.",
  "  A minimum age for new releases in your package manager helps.",
  `${mark.warn()} If a push to the default branch deploys, each of these merges starts that deploy.`,
];

const checksThere = (repo: string, names: readonly string[]): Promise<NamedCheck[]> =>
  namedChecks(ghIn(paths().home), repo, names);

/** This command's own terminal, or null where nobody sits at one. */
const ownTerminal = (): Io | null =>
  process.stdin.isTTY && process.stdout.isTTY ? terminalIo() : null;

/** By name and by who reports it, in no order; how that one is called doesn't matter. */
const idsOf = (checks: readonly NamedCheck[]): string[] =>
  checks.map((one) => JSON.stringify([one.name, one.from.id])).sort();

export async function mergeUpdates(
  config: Config,
  action: "allow" | "remove",
  domain: string,
  repo: string,
  names: readonly string[],
  o: { open?: typeof ownTerminal; checksOf?: typeof checksThere } = {},
): Promise<void> {
  const name = bold(repo.toLowerCase());
  if (action === "remove") {
    changeConfig((now) => nextUpdates(now, action, domain, repo, []));
    return say(
      `${mark.ok()} Wake no longer merges ${bold(domain)}'s dependency updates in ${name}`,
    );
  }
  // Refused, nothing is asked.
  mayAllow(config, domain, repo, names);
  // It is meant to be the owner's own yes. A run can't give it: its sandbox keeps Wake's folder
  // from it. Another program that runs as the owner can, with a terminal of its own making.
  const io = (o.open ?? ownTerminal)();
  if (!io) {
    throw new Error(
      "Nothing is changed: this needs a yes from a person, so run it yourself in a terminal.",
    );
  }
  let asked: NamedCheck[];
  try {
    asked = await (o.checksOf ?? checksThere)(repo, [...new Set(names)]);
    const stands = updateChecks(config, domain, repo) ?? [];
    if (!Bun.deepEquals(idsOf(asked), idsOf(stands))) {
      // Asked after what it is a yes to, and kept only then.
      for (const line of consentLines(name, asked)) io.say(line);
      const isYes = await confirm(io, "Let Wake merge these?", false);
      if (!isYes) return say("Nothing is changed.");
      changeConfig((now) => nextUpdates(now, action, domain, repo, asked));
    }
  } finally {
    io.close();
  }
  say(
    `${mark.ok()} Wake merges a dependency update ${bold(domain)} lists in ${name} once this passed: ${saidOf(asked)}`,
  );
  say(
    dim(
      `  Take it back with wakectl merges remove ${repo.toLowerCase()} --updates --app ${domain}`,
    ),
  );
}
