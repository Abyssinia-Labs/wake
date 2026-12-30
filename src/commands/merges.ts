// `wakectl merges [allow|remove <owner/name>] [--app <domain>]`: where Wake
// merges a fix once the version its owner approved is live (merge/merges.ts),
// and what became of the last ones. Off until this machine's owner says so,
// on top of `wakectl incidents allow`. It changes only that consent: nothing
// here merges, whoever calls it, and no other command does.
import { type Config, changeConfig, incidentsAllowed, loadConfig, paths } from "../config";
import { isRepo } from "../contract";
import { say } from "../log";
import { givenUp, type KeptMerge, mergesFile, readKept, says } from "../merge/kept";
import { ago, bold, cyan, dim, mark } from "../ui";
import { domainOf, incidentsLine, withoutRepo } from "./repos";

const USAGE = "usage: wakectl merges [allow|remove <owner/name>] [--app <domain>]";
const SHOWN = 10;

function keptLines(one: KeptMerge, now: number): string[] {
  const name = bold(`${one.repo}#${one.pull}`);
  const heard = givenUp(one, now)
    ? ` · ${one.domain} never confirmed it`
    : ` · ${one.domain}: delivery not confirmed`;
  const when = dim(`· ${ago(one.at, now)}${one.told ? "" : heard}`);
  if (one.outcome.merged) {
    return [`  ${mark.ok()} ${name} merged as ${one.outcome.commit.slice(0, 7)} ${when}`];
  }
  return [
    `  ${mark.warn()} ${name} not merged: ${says(one.outcome.why)} ${when}`,
    `    ${dim("yours to do:")} ${cyan(`https://github.com/${one.repo}/pull/${one.pull}`)}`,
  ];
}

export function mergesLines(config: Config, kept: readonly KeptMerge[], now: number): string[] {
  const entries = Object.entries(config.merges);
  const lines =
    entries.length === 0
      ? [
          `Wake merges nothing here. ${dim("To let it merge a fix once it is live, one repository at a time:")} ${cyan("wakectl merges allow <owner/name>")}`,
        ]
      : entries.flatMap(([domain, repos]) => [
          bold(domain),
          ...repos.map((repo) => `  ${mark.ok()} ${repo}`),
        ]);
  const last = kept.slice(-SHOWN).reverse();
  if (last.length > 0) lines.push("", bold("Last fixes"));
  return [...lines, ...last.flatMap((one) => keptLines(one, now))];
}

/** The config after `repo`'s consent is given or taken back; it is given only where incidents may run. */
export function nextMerges(
  config: Config,
  action: "allow" | "remove",
  domain: string,
  repo: string,
): Config {
  const name = repo.toLowerCase();
  const without = withoutRepo(config.merges, domain, name);
  if (action === "remove") return { ...config, merges: without };
  if (!incidentsAllowed(config, domain, name)) {
    throw new Error(`Let its incidents start runs here first: ${incidentsLine(domain, name)}`);
  }
  return { ...config, merges: { ...without, [domain]: [...(without[domain] ?? []), name] } };
}

export async function merges(
  action: string | undefined,
  repo: string | undefined,
  app: string | undefined,
): Promise<void> {
  const config = await loadConfig();
  if (action === undefined) {
    return say(mergesLines(config, await readKept(mergesFile(paths())), Date.now()).join("\n"));
  }
  if ((action !== "allow" && action !== "remove") || !repo) throw new Error(USAGE);
  if (!isRepo(repo)) throw new Error(`${repo} isn't owner/name, as on GitHub.`);
  const domain = domainOf(config, app);
  changeConfig((now) => nextMerges(now, action, domain, repo));
  const name = bold(repo.toLowerCase());
  if (action === "remove") {
    return say(`${mark.ok()} Wake no longer merges ${bold(domain)}'s live fixes in ${name}`);
  }
  say(
    `${mark.ok()} Once ${bold(domain)} says a fix you approved is live, Wake merges its pull request in ${name}`,
  );
  say(
    dim(
      "  With your GitHub sign-in, only at the commit that is live, only from an incident's fix branch\n" +
        "  into the default branch, and never past a check, review or rule. No run can do it.\n" +
        "  If a push to the default branch deploys, this merge starts that deploy too.\n" +
        `  Take it back with wakectl merges remove ${repo.toLowerCase()} --app ${domain}`,
    ),
  );
}
