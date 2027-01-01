// `wakectl update`: the newest @abyssinia-labs/wake from npm, what the
// listener does about it, and what changed since the version it replaced. A
// copy run from a checkout of the repository is the person's to update
// with git, and a single binary is whatever installed it's to update, so
// each is told so and left alone.
import { readFile } from "node:fs/promises";
import pkg from "../../package.json";
import { paths } from "../config";
import { appRunsIt, daemonFor } from "../daemon";
import { type Exec, exec } from "../exec";
import { installKindOf, PACKAGE } from "../install-kind";
import { say } from "../log";
import { isAlive, type ListenerState, readState } from "../state";
import { bold, cyan, dim, mark, spin, tildify } from "../ui";
import { installedNotes, whatsNew } from "../whats-new";

const VERSION = /^\d+\.\d+\.\d+$/;

/** Whether `latest` is newer than `current`, part by part. */
export function isNewer(latest: string, current: string): boolean {
  const a = latest.split(".").map(Number);
  const b = current.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}

export async function latestVersion(fetcher: typeof fetch = fetch): Promise<string> {
  const res = await fetcher(
    `https://registry.npmjs.org/-/package/${PACKAGE.replace("/", "%2f")}/dist-tags`,
  );
  if (!res.ok) throw new Error(`npm answered ${res.status}.`);
  const tags: unknown = await res.json();
  const latest =
    typeof tags === "object" && tags !== null ? (tags as Record<string, unknown>).latest : null;
  if (typeof latest !== "string" || !VERSION.test(latest))
    throw new Error("npm named no latest version.");
  return latest;
}

/**
 * What becomes of the listener that runs this install, in words. It isn't
 * restarted from here: a claim, a merge or an answer to an app under way is
 * in no file, so only the listener knows when nothing would be cut off.
 */
export function listenerAfter(state: ListenerState | null): string {
  if (!state) return `The listener isn't running: ${cyan("wakectl install")} starts it.`;
  if (state.renews) {
    const going = state.runs.length;
    if (going === 0)
      return "The listener starts again as the new version in a minute or two, once nothing is under way.";
    return `The listener starts again as the new version by itself, once ${going === 1 ? "the run" : `the ${going} runs`} going now ${going === 1 ? "is" : "are"} done.`;
  }
  return `The listener goes on as the older version until you start it again: ${cyan("wakectl install")}, while no run is going.`;
}

async function tellOfListener(run: Exec, script: string): Promise<void> {
  const daemon = daemonFor();
  const app = await daemon?.appAgent(run);
  if (app) {
    say(dim(`  ${appRunsIt(app)}, with the wakectl it carries: the app updates that one.`));
    return;
  }
  const service = daemon ? await readFile(daemon.path, "utf8").catch(() => null) : null;
  if (service === null) {
    say(dim(`  The listener isn't installed: ${cyan("wakectl install")} starts it.`));
    return;
  }
  if (!service.includes(script)) {
    say(
      dim(
        `  Your listener runs another copy of Wake; ${cyan("wakectl install")} moves it onto this one.`,
      ),
    );
    return;
  }
  const last = await readState(paths().state);
  say(dim(`  ${listenerAfter(last && isAlive(last.pid) ? last : null)}`));
}

export async function update(run: Exec = exec): Promise<void> {
  const script = process.argv[1];
  const current = pkg.version;
  const latest = await spin("Asking npm for the latest Wake", () => latestVersion());
  const kind = installKindOf(script);
  if (kind === "source") {
    say(
      `${mark.warn()} This wakectl runs from a checkout (${tildify(script ?? "?")}), at ${current}; npm has ${latest}.`,
    );
    say(dim(`  Update it there with git pull, or install the package: bun add -g ${PACKAGE}`));
    return;
  }
  if (!isNewer(latest, current)) {
    say(`${mark.ok()} Wake ${bold(current)} is the latest`);
    return;
  }
  if (kind === "binary") {
    say(
      `${mark.warn()} This wakectl is a single binary (${tildify(process.execPath)}), at ${current}; ${latest} is out.`,
    );
    say(
      dim(
        "  Whatever installed it updates it: the app that carries it, or a new binary from the release on GitHub.",
      ),
    );
    return;
  }
  const result = await spin(`Installing Wake ${latest}`, () =>
    run(["bun", "add", "-g", `${PACKAGE}@${latest}`]),
  );
  if (result.code !== 0) {
    throw new Error(
      `bun add failed: ${(result.stderr || result.stdout).trim().split("\n").at(-1) ?? ""}`,
    );
  }
  say(`${mark.ok()} Updated Wake ${current} → ${bold(latest)}`);
  if (script) await tellOfListener(run, script);
  // Read from the files just installed, which are the new version's.
  const notes = whatsNew(script ? await installedNotes(script) : null, current, latest);
  if (notes.length > 0) say(`\n${notes.join("\n")}`);
}
