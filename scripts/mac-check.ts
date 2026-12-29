// What a Mac of ours says of a release's Mac executables, across two machines
// that never meet. latem runs release-mac.yml on the Mac, which posts a check
// on the commit with the sha256 of what it tested. mac-binaries.yml waits for
// it on GitHub's Linux, and holds it against the files it built itself.
//
//   bun scripts/mac-check.ts report success|failure VERSION FILE...
//   bun scripts/mac-check.ts wait VERSION FILE...
import { appendFileSync } from "node:fs";
import { say, warn } from "../src/log";

/** The latem-ci App, by its id: any App may post a check of any name. */
const LATEM = 5520242;
const FAILED = "It did not pass on a Mac";

export type Check = {
  id: number;
  app: number;
  status: string;
  conclusion: string | null;
  title: string | null;
};
export type Verdict = { is: "passed" | "none" } | { is: "refused"; why: string };

export const checkName = (version: string): string => `release test ${version}`;

export async function titleOf(files: string[]): Promise<string> {
  const sums = await Promise.all(
    files.map(async (file) =>
      new Bun.CryptoHasher("sha256").update(await Bun.file(file).arrayBuffer()).digest("hex"),
    ),
  );
  return `sha256 ${sums.join(" ")}`;
}

/** The newest finished answer counts, since a re-run posts another. */
export function verdict(checks: Check[], want: string): Verdict {
  const last = checks
    .filter((c) => c.app === LATEM && c.status === "completed")
    .sort((a, b) => a.id - b.id)
    .at(-1);
  if (!last) return { is: "none" };
  if (last.conclusion !== "success") {
    return { is: "refused", why: `the Mac's test ended ${last.conclusion}: ${last.title}` };
  }
  if (last.title !== want) {
    return { is: "refused", why: `the Mac tested "${last.title}", and this release is "${want}"` };
  }
  return { is: "passed" };
}

const record = (x: unknown): Record<string, unknown> =>
  typeof x === "object" && x !== null ? (x as Record<string, unknown>) : {};
const text = (x: unknown): string | null => (typeof x === "string" ? x : null);

/** GitHub's answer, narrowed. Anything that isn't a check is left out. */
export function checksIn(body: unknown): Check[] {
  const runs = record(body).check_runs;
  return (Array.isArray(runs) ? runs : []).flatMap((run: unknown) => {
    const r = record(run);
    const app = record(r.app).id;
    if (typeof r.id !== "number" || typeof app !== "number") return [];
    return [
      {
        id: r.id,
        app,
        status: text(r.status) ?? "",
        conclusion: text(r.conclusion),
        title: text(record(r.output).title),
      },
    ];
  });
}

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

function github(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`https://api.github.com/repos/${env("GITHUB_REPOSITORY")}/${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${env("GH_TOKEN")}`,
      accept: "application/vnd.github+json",
      "user-agent": "wake-release",
    },
    signal: AbortSignal.timeout(30_000),
  });
}

/** Posted, or an error: an answer nobody got reads as no Mac being free. */
async function report(conclusion: string, version: string, files: string[]): Promise<void> {
  const title = conclusion === "success" ? await titleOf(files) : FAILED;
  const body = JSON.stringify({
    name: checkName(version),
    head_sha: env("COMMIT"),
    status: "completed",
    conclusion,
    output: { title, summary: "Both Mac executables, built and tested on a Mac of ours." },
  });
  for (let attempt = 1; attempt <= 5; attempt++) {
    const status = await github("check-runs", { method: "POST", body }).then(
      (r) => r.status,
      () => 0,
    );
    if (status === 201) return say(`Posted "${checkName(version)}": ${conclusion}, ${title}`);
    warn(`GitHub answered ${status || "nothing"} to attempt ${attempt}`);
    await Bun.sleep(5_000);
  }
  throw new Error("could not post what this Mac tested");
}

async function wait(version: string, files: string[]): Promise<void> {
  const want = await titleOf(files);
  const seconds = Number(process.env.WAIT_SECONDS ?? 600);
  say(`Waiting up to ${seconds}s for a Mac to test ${version} (${want})`);
  const query = new URLSearchParams({
    check_name: checkName(version),
    app_id: String(LATEM),
    filter: "all",
    per_page: "100",
  });
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    // No answer from GitHub is no answer from the Mac: asked for again.
    const body: unknown = await github(`commits/${env("COMMIT")}/check-runs?${query}`).then(
      (r) => (r.ok ? r.json() : null),
      () => null,
    );
    const said = verdict(checksIn(body), want);
    if (said.is === "refused") throw new Error(said.why);
    if (said.is === "passed" || Date.now() >= deadline) {
      say(said.is === "passed" ? "A Mac tested these very files." : "No Mac of ours answered.");
      return appendFileSync(env("GITHUB_OUTPUT"), `result=${said.is}\n`);
    }
    await Bun.sleep(15_000);
  }
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  try {
    if (command === "report") {
      const [conclusion = "", version = "", ...files] = rest;
      await report(conclusion === "success" ? "success" : "failure", version, files);
    } else if (command === "wait") {
      const [version = "", ...files] = rest;
      await wait(version, files);
    } else {
      throw new Error("say report or wait");
    }
  } catch (error) {
    warn(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
