// Which of the three ways this wakectl got onto the machine, by where its
// script lies: `wakectl update` and the listener's renewal each go by it.
export const PACKAGE = "@abyssinia-labs/wake";
const GLOBAL_MARK = `/install/global/node_modules/${PACKAGE}/`;

export type InstallKind = "global" | "source" | "binary";

/**
 * A global Bun install, a checkout of the repository, or a single binary
 * (`bun build --compile`), whose script lives in Bun's embedded files:
 * `/$bunfs/` on macOS and Linux.
 */
export function installKindOf(script: string | undefined): InstallKind {
  if (script?.startsWith("/$bunfs/")) return "binary";
  return script?.includes(GLOBAL_MARK) ? "global" : "source";
}
