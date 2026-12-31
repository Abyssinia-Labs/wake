// A listed fix or update by all that the app said of it (merges.ts).
import { mergesLine, updatesLine } from "../commands/repos";
import type { LiveFix } from "../contract-merge";

/** Another pull request, commit or rule under the same id is another one. */
export const fixKey = (domain: string, f: LiveFix): string =>
  [domain, f.id, f.repo, f.pull, f.head, f.branch, f.base, f.rule].join(" ");
export const has = (fixes: readonly LiveFix[], fix: LiveFix): boolean =>
  fixes.some((one) => fixKey("", one) === fixKey("", fix));
export const nameOf = (fix: Pick<LiveFix, "repo" | "pull">): string => `${fix.repo}#${fix.pull}`;

/** That this machine's owner didn't allow it, with the command that does. */
export function notAllowed(domain: string, fix: LiveFix): string {
  return fix.rule === "update"
    ? `${nameOf(fix)} is a dependency update of ${domain}'s, and Wake may not merge those there: ${updatesLine(domain, fix.repo)}`
    : `${nameOf(fix)} is live on ${domain}, and Wake may not merge there: ${mergesLine(domain, fix.repo)}`;
}
