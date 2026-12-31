// `wakectl repos`: which repositories each app may run in on this machine.
// An app names the repository in each summons; without this, any clone in
// the folders Wake looks in would do (the security pass, 2026-10-08).
import { resolve } from "node:path";
import { trustClone } from "../clone-guard";
import { type Config, changeConfig, domainKey, loadConfig, paths } from "../config";
import { isRepo } from "../contract";
import { exec } from "../exec";
import { say } from "../log";
import { forgetUnlisted } from "../prove/access";
import { bold, cyan, dim, mark } from "../ui";

/** The domain a command means: the one given, or the only one paired. */
export function domainOf(config: Config, given: string | undefined): string {
  if (given) return domainKey(given);
  const domains = [...new Set(Object.values(config.apps).map((app) => app.domain))];
  const [only] = domains;
  if (domains.length === 1 && only) return only;
  throw new Error(
    domains.length === 0
      ? "Nothing is paired yet: wakectl pair first."
      : `Say which app: ${domains.join(", ")}.`,
  );
}

/** The command a ticket tells the person to run, word for word. */
export function approveLine(domain: string, repo: string): string {
  return `wakectl repos allow ${repo.toLowerCase()} --app ${domainKey(domain)}`;
}

/** The command that lets an app's incidents start runs in a repository (incidents.ts). */
export function incidentsLine(domain: string, repo: string): string {
  return `wakectl incidents allow ${repo.toLowerCase()} --app ${domainKey(domain)}`;
}

/** The command that lets Wake merge an app's live fixes in a repository (merge/merges.ts). */
export function mergesLine(domain: string, repo: string): string {
  return `wakectl merges allow ${repo.toLowerCase()} --app ${domainKey(domain)}`;
}

/** The command that lets Wake merge an app's dependency updates in a repository (merge/updates.ts). */
export function updatesLine(domain: string, repo: string): string {
  return `${mergesLine(domain, repo)} --updates --check "<a check's name>"`;
}

export function reposLines(config: Config): string[] {
  const entries = Object.entries(config.repos);
  if (entries.length === 0) {
    return [
      `No repositories approved yet. ${dim("A run is refused until its repository is:")} ${cyan("wakectl repos allow <owner/name>")}`,
    ];
  }
  return entries.flatMap(([domain, repos]) => [
    bold(domain),
    ...repos.map((repo) => `  ${mark.ok()} ${repo}`),
  ]);
}

/** The lists, with `repo` out of the domain's. */
export function withoutRepo(
  lists: Record<string, string[]>,
  domain: string,
  repo: string,
): Record<string, string[]> {
  const rest = (lists[domain] ?? []).filter((one) => one !== repo);
  const next = { ...lists, [domain]: rest };
  if (rest.length === 0) delete next[domain];
  return next;
}

/** `wakectl repos [allow|remove <owner/name>] [--app <domain>]`. */
export async function repos(
  action: string | undefined,
  repo: string | undefined,
  app: string | undefined,
): Promise<void> {
  const config = await loadConfig();
  if (action === undefined) return say(reposLines(config).join("\n"));
  if (action === "trust-clone" && repo) {
    const folder = resolve(repo);
    const accepted = await trustClone(exec, folder, paths().clones);
    return say(
      `${mark.ok()} Wake runs git in ${bold(folder)} with its settings as they are${accepted.length ? `: ${accepted.join(", ")}` : ""}`,
    );
  }
  if ((action !== "allow" && action !== "remove") || !repo) {
    throw new Error(
      "usage: wakectl repos [allow|remove <owner/name>] [--app <domain>] | repos trust-clone <folder>",
    );
  }
  if (!isRepo(repo)) throw new Error(`${repo} isn't owner/name, as on GitHub.`);
  const domain = domainOf(config, app);
  const name = repo.toLowerCase();
  const after = changeConfig((now) => {
    const without = withoutRepo(now.repos, domain, name);
    // Taken back with it: approving the repository again doesn't bring incidents along (config.ts).
    if (action === "remove") return { ...now, repos: without };
    return { ...now, repos: { ...without, [domain]: [...(without[domain] ?? []), name] } };
  });
  await forgetUnlisted(config, after);
  say(
    action === "allow"
      ? `${mark.ok()} ${bold(domain)} may run in ${bold(name)} on this machine`
      : `${mark.ok()} ${bold(domain)} no longer runs in ${bold(name)} here`,
  );
}
