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

export function mergeUpdates(
  action: "allow" | "remove",
  domain: string,
  repo: string,
  checks: readonly string[],
): void {
  const after = changeConfig((now) => nextUpdates(now, action, domain, repo, checks));
  const name = bold(repo.toLowerCase());
  if (action === "remove") {
    say(`${mark.ok()} Wake no longer merges ${bold(domain)}'s dependency updates in ${name}`);
    return;
  }
  const named = (updateChecks(after, domain, repo) ?? []).join(", ");
  say(
    `${mark.ok()} Wake merges a dependency update ${bold(domain)} lists in ${name} once this passed: ${named}`,
  );
  say(
    dim(
      "  With your GitHub sign-in, and nobody looks at it first. Only when package.json files and\n" +
        "  lockfiles alone change, versions only go up, none to a new major (below 1.0, a new minor),\n" +
        "  and all of it on top of the default branch as it is then. The rest stays yours. No run can do it.\n" +
        "  If a push to the default branch deploys, this merge starts that deploy too.\n" +
        `  Take it back with wakectl merges remove ${repo.toLowerCase()} --updates --app ${domain}`,
    ),
  );
}
