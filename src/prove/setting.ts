// Where Wake may run a check's test itself, and with what (`wakectl proofs`).
// The machine's owner sets it, one repository at a time, from the runners
// Wake knows: neither the app nor the agent names a command.

/** The test runners Wake knows how to start and read (runners.ts). */
export const RUNNERS = ["bun", "vitest"] as const;
export type Runner = (typeof RUNNERS)[number];

/** In `repo`, tests under `folder` ("" for all of it) run with `runner`, from that folder. */
export type ProofSetting = { repo: string; folder: string; runner: Runner };

export const isRunner = (v: unknown): v is Runner => RUNNERS.some((one) => one === v);

/** A folder of a repository, as `packages/web`; "" is its top one. */
export function isFolder(v: unknown): v is string {
  if (v === "") return true;
  return (
    typeof v === "string" &&
    /^[A-Za-z0-9_@.][A-Za-z0-9_@. /-]*$/.test(v) &&
    v.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part !== ".git")
  );
}

/** The lists as the config file has them; an entry that can't be read is left out. */
export function readProofs(
  v: unknown,
  keyOf: (domain: string) => string,
  isRepo: (v: unknown) => v is string,
): Record<string, ProofSetting[]> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
  const out: Record<string, ProofSetting[]> = {};
  for (const [domain, list] of Object.entries(v)) {
    const listed: unknown[] = Array.isArray(list) ? list : [];
    const settings = listed.flatMap((one): ProofSetting[] => {
      if (typeof one !== "object" || one === null) return [];
      const { repo, folder, runner } = one as Record<string, unknown>;
      return isRepo(repo) && isFolder(folder) && isRunner(runner)
        ? [{ repo: repo.toLowerCase(), folder, runner }]
        : [];
    });
    if (settings.length > 0) out[keyOf(domain)] = settings;
  }
  return out;
}

/** The setting for a file of `repo`: the one with the deepest folder it is in. */
export function settingFor(
  settings: readonly ProofSetting[],
  repo: string,
  file: string,
): ProofSetting | null {
  const around = settings.filter(
    (one) =>
      one.repo === repo.toLowerCase() && (one.folder === "" || file.startsWith(`${one.folder}/`)),
  );
  return around.sort((a, b) => b.folder.length - a.folder.length)[0] ?? null;
}
