// From a commit Wake checked to a pull request. What isn't delivered yet is
// kept in Wake's own folder, which no run may write: the commit's id, so
// exactly that commit is pushed and nothing that came after it, and its
// message. A delivery that failed is tried again by the branch's next
// successful run (the PR 80 review, items 2 and 7).
import { createHash } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { cleanEnv, lastLine, spawn } from "../clean-git";
import { writeJson } from "../config";
import { isRecord } from "../contract";
import type { FenceRecord } from "../run-fence";
import { ghCall, pushArgs } from "../run-tools";
import { type Message, pullText } from "./message";

export type Undelivered = { commit: string; message: Message };

function fileFor(r: FenceRecord, wakeDir: string): string {
  const name = createHash("sha256").update(`${r.commonDir}#${r.branch}`).digest("hex");
  return join(wakeDir, "undelivered", `${name.slice(0, 32)}.json`);
}

/** Wake's last commit on the branch that isn't in a pull request yet, if there is one. */
export async function undelivered(r: FenceRecord, wakeDir: string): Promise<Undelivered | null> {
  let kept: unknown;
  try {
    kept = JSON.parse(await readFile(fileFor(r, wakeDir), "utf8"));
  } catch {
    // None, or one nobody can read: its commit is then one Wake can't vouch for.
    return null;
  }
  if (!isRecord(kept) || !isRecord(kept.message) || typeof kept.commit !== "string") return null;
  const { title, body } = kept.message;
  if (typeof title !== "string" || typeof body !== "string") return null;
  return { commit: kept.commit, message: { title, body } };
}

export async function keep(r: FenceRecord, wakeDir: string, u: Undelivered): Promise<void> {
  await mkdir(join(wakeDir, "undelivered"), { recursive: true, mode: 0o700 });
  await writeJson(fileFor(r, wakeDir), u);
}

export async function delivered(r: FenceRecord, wakeDir: string): Promise<void> {
  await rm(fileFor(r, wakeDir), { force: true });
}

/** Pushes that one commit to the run's branch; git refuses it when origin has moved on. */
export async function push(r: FenceRecord, commit: string): Promise<void> {
  const done = await spawn(pushArgs(r, commit), { cwd: r.commonDir, env: cleanEnv(r) });
  if (done.code !== 0) throw new Error(lastLine(done.stderr) || `git push exited ${done.code}`);
}

const PULL = /^https:\/\/\S{1,300}$/;

/** Opens the branch's pull request unless one is open or had this commit, and says which. */
export async function openPull(
  r: FenceRecord,
  o: { work: Undelivered; run: string; cwd: string },
): Promise<string> {
  if (!r.gh) throw new Error("gh isn't installed");
  // Away from the worktree: gh needn't read the branch's git settings at all.
  const at = { cwd: o.cwd, env: cleanEnv(r) };
  const listed = await spawn(
    [
      ...[r.gh, "pr", "list", "--repo", r.repo, "--head", r.branch, "--state", "all"],
      ...["--json", "url,state,headRefOid,isCrossRepository"],
    ],
    at,
  );
  if (listed.code !== 0) throw new Error(lastLine(listed.stderr) || "gh pr list failed");
  const pulls: unknown = JSON.parse(listed.stdout.toString("utf8"));
  const there = (Array.isArray(pulls) ? pulls : []).filter(isRecord).find(
    (one) =>
      // A fork's branch may have the same name.
      one.isCrossRepository === false && (one.state === "OPEN" || one.headRefOid === o.work.commit),
  );
  if (there) return `its pull request is already there: ${there.url}`;
  const { args } = ghCall(r, [
    ...["pr", "create", "--title", o.work.message.title],
    ...["--body-file", "-"],
  ]);
  const made = await spawn(args, { ...at, stdin: pullText(o.work.message, o.run) });
  if (made.code !== 0) throw new Error(lastLine(made.stderr) || "gh pr create failed");
  const url = lastLine(made.stdout.toString("utf8"));
  return `opened the pull request${PULL.test(url) ? `: ${url}` : ""}`;
}
