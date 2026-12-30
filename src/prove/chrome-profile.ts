// The folder a Chrome of Wake's runs in (chrome.ts): new for each, and gone
// with it. What it holds is as good as the account it signed in with, so one
// that a Wake left behind, killed before it could tidy, goes with the next
// start or the next check. A folder is Wake's own only by the mark in it, and
// in use while the Wake or the Chrome that the mark names is still there.
import { writeFileSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isRecord } from "../contract";
import { processes } from "../processes";

const PREFIX = "wake-chrome-";
const MARK = "wake-profile.json";
/** What it fetches ahead for a page nobody opened: never (2). */
const PREFERENCES = { net: { network_prediction_options: 2 } };

/** The Wake that made it, by its number and when it began, and the group its Chrome leads. */
type Mark = { made: "wake"; pid: number; started: string; group: number | null };

/** When this Wake began, as `ps` says it; "" where it can't. A number alone can be somebody else's by now. */
let began: Promise<string> | undefined;
const beganAt = async (): Promise<string> => {
  const all = await processes();
  return all?.rows.find((row) => row.pid === process.pid)?.started ?? "";
};

export type Profile = {
  folder: string;
  /** Written the moment its Chrome is there: from then on that alone keeps it, too. */
  usedBy: (group: number) => void;
  remove: () => Promise<void>;
};

const remove = (folder: string): Promise<void> =>
  rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

/** A folder to run in, which isn't left behind half made. */
export async function newProfile(): Promise<Profile> {
  began ??= beganAt();
  const started = await began;
  const folder = await mkdtemp(join(tmpdir(), PREFIX));
  const mark = (group: number | null): void => {
    const one: Mark = { made: "wake", pid: process.pid, started, group };
    writeFileSync(join(folder, MARK), JSON.stringify(one), { mode: 0o600 });
  };
  try {
    mark(null);
    await mkdir(join(folder, "Default"));
    await Bun.write(join(folder, "Default", "Preferences"), JSON.stringify(PREFERENCES));
    return { folder, usedBy: mark, remove: () => remove(folder) };
  } catch (error) {
    await remove(folder).catch(() => undefined);
    throw error;
  }
}

/** The mark in it, or null: no folder of this user's own, or one that Wake didn't make. */
async function markOf(folder: string): Promise<Mark | null> {
  try {
    const [its, file] = [await lstat(folder), await lstat(join(folder, MARK))];
    // Never a link, nor what somebody else on this machine put there to be followed.
    if (!its.isDirectory() || !file.isFile() || its.uid !== process.getuid?.()) return null;
    const said: unknown = JSON.parse(await readFile(join(folder, MARK), "utf8"));
    if (!isRecord(said) || said.made !== "wake") return null;
    const { pid, started, group } = said;
    if (typeof pid !== "number" || typeof started !== "string") return null;
    if (group !== null && typeof group !== "number") return null;
    return { made: "wake", pid, started, group };
  } catch {
    return null;
  }
}

/** Removes those whose Wake and Chrome are both gone, and says how many. */
export async function sweepProfiles(): Promise<number> {
  const named = (await readdir(tmpdir())).filter((one) => one.startsWith(PREFIX));
  const left: { folder: string; mark: Mark }[] = [];
  for (const name of named) {
    const folder = join(tmpdir(), name);
    const mark = await markOf(folder);
    if (mark && mark.pid !== process.pid) left.push({ folder, mark });
  }
  if (left.length === 0) return 0;
  // Listed after the marks were read: what is in use by now is in the list.
  const all = await processes();
  if (!all) return 0;
  const used = ({ pid, started, group }: Mark): boolean =>
    all.rows.some(
      (row) =>
        (row.pid === pid && (started === "" || row.started === started)) || row.group === group,
    );
  const gone = left.filter((one) => !used(one.mark));
  // One that can't go keeps no other from it.
  const done = await Promise.allSettled(gone.map((one) => remove(one.folder)));
  return done.filter((one) => one.status === "fulfilled").length;
}
