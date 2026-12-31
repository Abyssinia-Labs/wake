// What the machine's owner said yes to, app by app and repository by
// repository, each on top of the one before: runs (`wakectl repos`), then
// incidents, then Wake's own proofs, looks at staging and merges. Part of
// config.ts, which reads and writes it.
import type { Config } from "./config";
import { isRecord, isRepo } from "./contract";

export function approvedRepos(v: unknown): Record<string, string[]> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
  const out: Record<string, string[]> = {};
  for (const [domain, list] of Object.entries(v)) {
    // Each entry on its own: one bad line drops itself, not the app's list.
    const listed: unknown[] = Array.isArray(list) ? list : [];
    const repos = listed.filter(isRepo).map((one) => one.toLowerCase());
    if (repos.length > 0) out[domainKey(domain)] = [...new Set(repos)];
  }
  return out;
}

/** Whether `domain` may run in `repo` on this machine. */
export function repoApproved(config: Config, domain: string, repo: string): boolean {
  return config.repos[domainKey(domain)]?.includes(repo.toLowerCase()) ?? false;
}

/** Whether `domain`'s incidents may start runs in `repo`: its owner's consent, on top of the approval. */
export function incidentsAllowed(config: Config, domain: string, repo: string): boolean {
  const allowed = config.incidents[domainKey(domain)]?.includes(repo.toLowerCase()) ?? false;
  return allowed && repoApproved(config, domain, repo);
}

/** Whether Wake may merge `domain`'s live fixes in `repo`: said apart, and only where its incidents may run. */
export function mergesAllowed(config: Config, domain: string, repo: string): boolean {
  const allowed = config.merges[domainKey(domain)]?.includes(repo.toLowerCase()) ?? false;
  return allowed && incidentsAllowed(config, domain, repo);
}

/** The checks a dependency update of `domain`'s has to pass in `repo` for Wake to merge it; null where it may not. */
export function updateChecks(config: Config, domain: string, repo: string): string[] | null {
  const checks = config.updates[domainKey(domain)]?.[repo.toLowerCase()];
  return checks?.length && repoApproved(config, domain, repo) ? checks : null;
}

/** Whether Wake may merge anything of `domain`'s, so that it asks for the list at all. */
export function mergesAny(config: Config, domain: string): boolean {
  const updates = config.updates[domainKey(domain)] ?? {};
  return (config.merges[domainKey(domain)]?.length ?? 0) > 0 || Object.keys(updates).length > 0;
}

type Updates = Config["updates"];

/** `updates` as the file has it. A repository without a check to go by is left out: Wake merges nothing unchecked. */
export function readUpdates(v: unknown): Updates {
  if (!isRecord(v)) return {};
  const out: Updates = {};
  for (const [domain, repos] of Object.entries(v)) {
    const kept: Record<string, string[]> = {};
    for (const [repo, checks] of Object.entries(isRecord(repos) ? repos : {})) {
      const names = Array.isArray(checks) ? checks.filter((one) => isCheckName(one)) : [];
      if (isRepo(repo) && names.length > 0) kept[repo.toLowerCase()] = [...new Set(names)];
    }
    if (Object.keys(kept).length > 0) out[domainKey(domain)] = kept;
  }
  return out;
}

/** A check's name as a pull request shows it. */
export function isCheckName(v: unknown): v is string {
  return typeof v === "string" && v.trim() === v && v.length > 0 && v.length <= 200;
}

/** The domain as the config and the Keychain name it. */
export function domainKey(domain: string): string {
  return domain
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/+$/, "");
}

/** The lists' entries that `keep` answers true for, and no domain without one. */
function only<T>(
  lists: Record<string, T[]>,
  keep: (domain: string, one: T) => boolean,
): Record<string, T[]> {
  return Object.fromEntries(
    Object.entries(lists)
      .map(([domain, list]): [string, T[]] => [domain, list.filter((one) => keep(domain, one))])
      .filter(([, list]) => list.length > 0),
  );
}

/** The consent `config` has, without what rested on one that was taken back. */
export function consented(config: Config): Config {
  const incidents = only(config.incidents, (domain, repo) => repoApproved(config, domain, repo));
  const kept = { ...config, incidents };
  const stays = (domain: string, one: { repo: string }) => incidentsAllowed(kept, domain, one.repo);
  return {
    ...kept,
    proofs: only(config.proofs, stays),
    staging: only(config.staging, stays),
    merges: only(config.merges, (domain, repo) => incidentsAllowed(kept, domain, repo)),
    // On the approval alone: an update has nothing to do with incidents.
    updates: Object.fromEntries(
      Object.entries(config.updates)
        .map(([domain, repos]): [string, Record<string, string[]>] => [
          domain,
          Object.fromEntries(
            Object.entries(repos).filter(([repo]) => repoApproved(config, domain, repo)),
          ),
        ])
        .filter(([, repos]) => Object.keys(repos).length > 0),
    ),
  };
}
