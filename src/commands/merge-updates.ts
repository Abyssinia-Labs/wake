// `wakectl merges allow <owner/name> --updates --check <name>`: where Wake
// merges an app's dependency updates that are safe by their own change
// (merge/updates.ts). A consent of its own: nobody approves such a commit,
// so the owner names here what has to pass instead. It rests on `wakectl
// repos allow` alone, and a live fix's consent neither brings it nor needs it.
import { type Config, changeConfig, repoApproved } from "../config";
import { isCheckName, updateChecks } from "../consent";
import { say } from "../log";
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
export const consentLines = (repo: string): string[] => [
  `Dependency updates in ${repo} will merge with your GitHub sign-in, and nobody looks at them first:`,
  "  · Only package.json files and lockfiles change. In a package.json versions only go up, none to",
  "    a new major (below 1.0, a new minor). A lockfile may name nothing from outside npm's registry.",
  "  · It is on top of the default branch as it is then. The rest stays yours, and no run can do it.",
  `${mark.warn()} Wake can't tell a good version from a bad one: a package that somebody took over an hour ago`,
  "  passes too, as do new versions of what your dependencies bring along, new majors among them.",
  "  A minimum age for new releases in your package manager helps.",
  `${mark.warn()} If a push to the default branch deploys, each of these merges starts that deploy.`,
];

export function mergeUpdates(
  config: Config,
  action: "allow" | "remove",
  domain: string,
  repo: string,
  checks: readonly string[],
): void {
  const change = () => changeConfig((now) => nextUpdates(now, action, domain, repo, checks));
  const name = bold(repo.toLowerCase());
  if (action === "remove") {
    change();
    say(`${mark.ok()} Wake no longer merges ${bold(domain)}'s dependency updates in ${name}`);
    return;
  }
  // What it is a yes to comes first. Refused, nothing of it is said.
  nextUpdates(config, action, domain, repo, checks);
  say(consentLines(name).join("\n"));
  const named = (updateChecks(change(), domain, repo) ?? []).join(", ");
  say(
    `${mark.ok()} Wake merges a dependency update ${bold(domain)} lists in ${name} once this passed: ${named}`,
  );
  say(
    dim(
      `  Take it back with wakectl merges remove ${repo.toLowerCase()} --updates --app ${domain}`,
    ),
  );
}
