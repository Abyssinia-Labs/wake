// `wakectl proofs [allow|remove <owner/name>] [--test bun|vitest] [--in <folder>]`:
// where Wake runs the test a check names itself, and with which runner
// (prove/prove.ts). Off until this machine's owner says so, on top of
// `wakectl incidents allow`; the runner is theirs to say, never the app's or
// the agent's.
import { type Config, changeConfig, incidentsAllowed, loadConfig } from "../config";
import { isRepo } from "../contract";
import { say } from "../log";
import { isFolder, isRunner, type ProofSetting, RUNNERS } from "../prove/setting";
import { bold, cyan, dim, mark } from "../ui";
import { domainOf, incidentsLine } from "./repos";

const USAGE = `usage: wakectl proofs [allow|remove <owner/name>] [--test ${RUNNERS.join("|")}] [--in <folder>] [--app <domain>]`;

/** The command that turns it on, word for word, for the log and the notes of `incidents`. */
export function proofsLine(domain: string, repo: string): string {
  return `wakectl proofs allow ${repo.toLowerCase()} --test ${RUNNERS.join("|")} --app ${domain}`;
}

const where = (folder: string): string => (folder === "" ? "" : ` in ${folder}`);

export function proofsLines(config: Config): string[] {
  const entries = Object.entries(config.proofs);
  if (entries.length === 0) {
    return [
      `Wake runs no check's test itself. ${dim("To let it, one repository at a time:")} ${cyan(`wakectl proofs allow <owner/name> --test ${RUNNERS.join("|")}`)}`,
    ];
  }
  return entries.flatMap(([domain, list]) => [
    bold(domain),
    ...list.map((one) => `  ${mark.ok()} ${one.repo} ${dim(`${one.runner}${where(one.folder)}`)}`),
  ]);
}

/** The config after it is allowed, or taken back: in one folder, or without one everywhere in the repository. */
export function nextProofs(
  config: Config,
  action: "allow" | "remove",
  domain: string,
  asked: { repo: string; folder?: string; runner?: ProofSetting["runner"] },
): Config {
  const repo = asked.repo.toLowerCase();
  const { folder, runner } = asked;
  const all = config.proofs[domain] ?? [];
  const gone = (one: ProofSetting): boolean =>
    one.repo === repo &&
    (action === "remove" && folder === undefined ? true : one.folder === (folder ?? ""));
  const rest = all.filter((one) => !gone(one));
  if (action === "allow") {
    if (!runner) throw new Error(USAGE);
    if (!incidentsAllowed(config, domain, repo)) {
      throw new Error(`Let its incidents start runs here first: ${incidentsLine(domain, repo)}`);
    }
    rest.push({ repo, folder: folder ?? "", runner });
  }
  const proofs = { ...config.proofs, [domain]: rest };
  if (rest.length === 0) delete proofs[domain];
  return { ...config, proofs };
}

export async function proofs(
  action: string | undefined,
  repo: string | undefined,
  o: { app?: string | undefined; test?: string | undefined; in?: string | undefined },
): Promise<void> {
  const config = await loadConfig();
  if (action === undefined) return say(proofsLines(config).join("\n"));
  if ((action !== "allow" && action !== "remove") || !repo) throw new Error(USAGE);
  if (!isRepo(repo)) throw new Error(`${repo} isn't owner/name, as on GitHub.`);
  const runner = o.test;
  if (runner !== undefined && !isRunner(runner)) {
    throw new Error(`Wake knows how to run ${RUNNERS.join(" and ")} tests, not ${runner}.`);
  }
  // As a person types it: ./packages/web/ is packages/web, and . is the top folder.
  const folder = o.in?.replace(/^\.(?:\/|$)/, "").replace(/\/+$/, "");
  if (folder !== undefined && !isFolder(folder)) {
    throw new Error(`${o.in} isn't a folder inside the repository, such as packages/web.`);
  }
  const domain = domainOf(config, o.app);
  changeConfig((now) =>
    nextProofs(now, action, domain, {
      repo,
      ...(folder === undefined ? {} : { folder }),
      ...(runner ? { runner } : {}),
    }),
  );
  const name = `${bold(repo.toLowerCase())}${where(folder ?? "")}`;
  if (action === "remove") {
    return say(`${mark.ok()} Wake no longer runs tests in ${name} itself for ${bold(domain)}`);
  }
  say(
    `${mark.ok()} When a check says yes to a fix in ${name}, Wake runs its test itself, with ${runner}`,
  );
  say(
    dim(
      "  In a sandbox without network, three times on the version that broke and on the fix.\n" +
        `  ${bold(domain)} gets what ran, how it ended and the end of its output.`,
    ),
  );
}
