// `wakectl incidents [allow|remove <owner/name>] [--app <domain>]`: where an
// app's incidents may start a run with nobody asking (incidents.ts). Off
// until this machine's owner says so, one repository at a time, on top of
// `wakectl repos allow`; the listener reads the config every half minute,
// so taking it back holds from the next incident.
import { type Config, changeConfig, loadConfig, repoApproved } from "../config";
import { isRepo } from "../contract";
import { MOST_ATTEMPTS } from "../incidents";
import { say } from "../log";
import { forgetUnlisted } from "../prove/access";
import { toolOf } from "../tools";
import { bold, cyan, dim, mark } from "../ui";
import { approveLine, domainOf, withoutRepo } from "./repos";

const USAGE = "usage: wakectl incidents [allow|remove <owner/name>] [--app <domain>]";

export function incidentsLines(config: Config): string[] {
  const entries = Object.entries(config.incidents);
  if (entries.length === 0) {
    return [
      `No app's incidents start runs here. ${dim("To let them, one repository at a time:")} ${cyan("wakectl incidents allow <owner/name>")}`,
    ];
  }
  return entries.flatMap(([domain, repos]) => [
    bold(domain),
    ...repos.map((repo) =>
      repoApproved(config, domain, repo)
        ? `  ${mark.ok()} ${repo}`
        : `  ${mark.warn()} ${repo} ${dim(`isn't approved, so none start: ${approveLine(domain, repo)}`)}`,
    ),
  ]);
}

/** The config after `repo`'s consent is given or taken back; it is given only where runs are approved. */
export function nextIncidents(
  config: Config,
  action: "allow" | "remove",
  domain: string,
  repo: string,
): Config {
  const name = repo.toLowerCase();
  const without = withoutRepo(config.incidents, domain, name);
  if (action === "remove") return { ...config, incidents: without };
  if (!repoApproved(config, domain, name)) {
    throw new Error(`Approve the repository first: ${approveLine(domain, name)}`);
  }
  return { ...config, incidents: { ...without, [domain]: [...(without[domain] ?? []), name] } };
}

/** What the owner should know once they consent, from how this machine is set up. */
export function consentNotes(config: Config, domain: string): string[] {
  const tools = Object.values(config.apps)
    .filter((app) => app.domain === domain)
    .map(toolOf);
  return [
    `  Claude Code writes the fix and Codex checks it: at most ${MOST_ATTEMPTS} attempts an incident, ${Math.min(config.incidentTimeoutMinutes, config.runTimeoutMinutes)} min each. No run merges.`,
    config.maxRuns > 1
      ? `  One of your ${config.maxRuns} runs at once is now kept for incidents, and one is always left for other work.`
      : "  You let one run go at once, so an incident waits for it to end: wakectl limits runs 2 keeps one free.",
    ...(tools.includes("claude")
      ? []
      : [`  Claude Code isn't paired with ${domain}, so nothing here writes a fix.`]),
    ...(tools.includes("codex")
      ? []
      : [`  Codex isn't paired with ${domain}, so nothing here checks a fix.`]),
  ];
}

export async function incidents(
  action: string | undefined,
  repo: string | undefined,
  app: string | undefined,
): Promise<void> {
  const config = await loadConfig();
  if (action === undefined) return say(incidentsLines(config).join("\n"));
  if ((action !== "allow" && action !== "remove") || !repo) throw new Error(USAGE);
  if (!isRepo(repo)) throw new Error(`${repo} isn't owner/name, as on GitHub.`);
  const domain = domainOf(config, app);
  const next = changeConfig((now) => nextIncidents(now, action, domain, repo));
  await forgetUnlisted(config, next);
  const name = bold(repo.toLowerCase());
  if (action === "remove") {
    return say(`${mark.ok()} ${bold(domain)}'s incidents no longer start runs in ${name} here`);
  }
  say(
    `${mark.ok()} ${bold(domain)}'s incidents may start runs in ${name} here, with nobody asking`,
  );
  for (const note of consentNotes(next, domain)) say(dim(note));
  say(dim(`  Take it back with wakectl incidents remove ${repo.toLowerCase()} --app ${domain}`));
}
