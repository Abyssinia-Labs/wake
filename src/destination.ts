// Where a push goes, asked at the time of the push. The clone's `origin`
// says one thing and git may do another (`pushurl`, `insteadOf`), and what
// the clone remembers as the default branch may be months old. Both have to
// be what the summons named before the person's sign-in is used (the PR 80
// review, item 1).
import { cleanGit } from "./clean-git";
import { isBranch } from "./contract";
import type { FenceRecord } from "./run-fence";
import { Refused } from "./run-tools";

/** `owner/name` of a URL on GitHub itself, whole: not one that only mentions it (repos.ts is looser). */
export function githubRepo(url: string): string | null {
  const match = url.match(
    /^(?:https:\/\/(?:[^/@\s]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/]|ssh:\/\/git@(?:github\.com:22|ssh\.github\.com:443)\/)([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i,
  );
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : null;
}

/** The remote's default branch now, once origin is the run's repository and nothing else; or Refused. */
export async function destination(r: FenceRecord): Promise<string> {
  for (const which of [["--push"], []]) {
    // As git will use them, every rewrite applied.
    const urls = (await cleanGit(r, ["remote", "get-url", ...which, "--all", "origin"])) ?? "";
    const all = urls.split("\n");
    if (all.length !== 1 || githubRepo(all[0] ?? "") !== r.repo.toLowerCase()) {
      throw new Refused(
        `the clone's origin ${which.length ? "pushes" : "leads"} somewhere other than ${r.repo}`,
      );
    }
  }
  const said = (await cleanGit(r, ["ls-remote", "--symref", "origin", "HEAD"])) ?? "";
  const branch = said.match(/^ref: refs\/heads\/(\S+)\tHEAD$/m)?.[1];
  if (!isBranch(branch)) throw new Refused("origin doesn't say which branch is its default");
  if (branch.toLowerCase() === r.branch.toLowerCase()) {
    throw new Refused(`${r.branch} is the default branch; a run never pushes it`);
  }
  return branch;
}
