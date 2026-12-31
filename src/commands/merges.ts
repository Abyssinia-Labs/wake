// `wakectl merges [allow|remove <owner/name>] [--app <domain>]`: where Wake
// merges a fix once the version its owner approved is live (merge/merges.ts),
// and what became of the last ones. Off until this machine's owner says so,
// on top of `wakectl incidents allow`. It changes only that consent: nothing
// here merges, whoever calls it, and no other command does. Dependency
// updates are a consent of their own, with `--updates` (merge-updates.ts).
import { type Config, changeConfig, incidentsAllowed, loadConfig, paths } from "../config";
import { isRepo } from "../contract";
import { say } from "../log";
import { mergesFile, readShown, type Shown, wordsOf } from "../merge/shown";
import { ago, bold, cyan, dim, mark } from "../ui";
import { mergeUpdates, updatesLines } from "./merge-updates";
import { domainOf, incidentsLine, withoutRepo } from "./repos";

const USAGE =
  "usage: wakectl merges [allow|remove <owner/name>] [--updates --check <name>] [--app <domain>]";
const SHOWN = 10;

function shownLines(one: Shown, now: number): string[] {
  const line = `${bold(`${one.repo}#${one.pull}`)} ${wordsOf(one)} ${dim(`· ${ago(one.at, now)}`)}`;
  if ("outcome" in one && one.outcome.merged) return [`  ${mark.ok()} ${line}`];
  const page = cyan(`https://github.com/${one.repo}/pull/${one.pull}`);
  // Of one that isn't settled, it is only where to look.
  return [
    `  ${mark.warn()} ${line}`,
    `    ${"outcome" in one ? `${dim("yours to do:")} ` : ""}${page}`,
  ];
}

export function mergesLines(config: Config, shown: readonly Shown[], now: number): string[] {
  const entries = Object.entries(config.merges);
  const updates = updatesLines(config);
  const lines =
    entries.length === 0
      ? [
          `Wake merges ${updates.length > 0 ? "no live fixes" : "nothing"} here. ${dim("To let it merge a fix once it is live, one repository at a time:")} ${cyan("wakectl merges allow <owner/name>")}`,
        ]
      : entries.flatMap(([domain, repos]) => [
          bold(domain),
          ...repos.map((repo) => `  ${mark.ok()} ${repo}`),
        ]);
  lines.push(...updates);
  const last = shown.slice(-SHOWN).reverse();
  if (last.length > 0) lines.push("", bold("Last ones"));
  return [...lines, ...last.flatMap((one) => shownLines(one, now))];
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
  o: { app?: string | undefined; updates?: boolean; check?: string[] | undefined } = {},
): Promise<void> {
  const config = await loadConfig();
  if (action === undefined) {
    return say(mergesLines(config, await readShown(mergesFile(paths())), Date.now()).join("\n"));
  }
  if ((action !== "allow" && action !== "remove") || !repo) throw new Error(USAGE);
  if (!isRepo(repo)) throw new Error(`${repo} isn't owner/name, as on GitHub.`);
  const domain = domainOf(config, o.app);
  if (o.updates) return mergeUpdates(config, action, domain, repo, o.check ?? []);
  if (o.check) throw new Error(`--check is for dependency updates: add --updates.\n${USAGE}`);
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
