// One summons, from a won claim to an outcome: find the clone, prepare the
// worktree (or a room, when there is no repository), start Claude Code.
import { join } from "node:path";
import { giveAttemptBack, takeAttempt } from "./attempts";
import { type ClaudeResult, type ClaudeRun, runClaude } from "./claude";
import { codexSettingsIn } from "./codex-trust";
import { type Config, type PairedApp, type Paths, paths, type RunMode, writeJson } from "./config";
import {
  type AgentTool,
  type Outcome,
  plainText,
  type Run,
  type RunReport,
  type Summons,
} from "./contract";
import type { Proof, Taken } from "./contract-prove";
import type { Exec } from "./exec";
import { type Finished, finishCodexRun } from "./finish/finish";
import { herdrRunning, runInHerdr } from "./herdr";
import type { Waiting } from "./herdr-waiting";
import { lastRunOn, readHistory } from "./history";
import {
  checkAsked,
  cleanUp,
  inOneStretch,
  outcomeOfCheck,
  refusedAtLast,
  refusedAtOnce,
} from "./incident-run";
import { attemptKey, incidentRole, MOST_ATTEMPTS, minutesFor, outOfAttempts } from "./incidents";
import { describeModel } from "./models";
import { soon } from "./proc-end";
import { CannotList } from "./processes";
import { type Guard, type Guarded, realGuard } from "./run-guard";
import { runName, runTitle } from "./run-name";
import { branchTurn, type RunPlace, settlePlace } from "./run-place";
import { runCodex } from "./runners/codex";
import { runCursor } from "./runners/cursor";
import { STOPPED } from "./stop";
import { SIGN_IN, signedOutReason, toolSignedIn } from "./tool-signin";
import { toolOf } from "./tools";
import { oneAtATime } from "./turns";
import { ANSWER_SCHEMA } from "./verdict";

/** A run under way; `sessionId` is empty until a tool that picks its own has said it. */
export type Started = {
  sessionId: string;
  cwd: string;
  tool: AgentTool;
  name: string;
  /** In a herdr tab rather than headless. */
  herdr: boolean;
};

export type RunDeps = {
  exec: Exec;
  /** Whether a herdr server is up to take a tab (herdr.ts). */
  herdrUp: () => Promise<boolean>;
  claude: (
    run: ClaudeRun,
    how: { mode: RunMode; ref: string; tool: AgentTool },
  ) => Promise<ClaudeResult>;
  newId: () => string;
  /** The run's reach, settled before it starts (run-guard.ts); none in a test that fakes the tools. */
  guard?: Guard;
  /** The local branches Wake made, as `<clone>#<branch>` (made.ts). */
  madeBranches?: () => Promise<string[]>;
  /** Commits, pushes and opens the pull request for a Codex run after it ends (finish/finish.ts). */
  finish?: (
    cwd: string,
    o: { ok: boolean; name: string; signal?: AbortSignal | undefined },
  ) => Promise<Finished>;
  /** Whether the tool is signed in; null when it doesn't say (tool-signin.ts). */
  signedIn?: (tool: AgentTool) => Promise<boolean | null>;
};

export const realDeps = (exec: Exec, fences: string = paths().fences): RunDeps => ({
  exec,
  guard: realGuard(fences),
  finish: (cwd, o) => finishCodexRun(fences, cwd, o),
  herdrUp: () => herdrRunning(exec),
  signedIn: (tool) => toolSignedIn(exec, tool),
  claude: async (run, how) => {
    if (how.mode === "herdr") return await runInHerdr({ ...run, ref: how.ref }, exec);
    // The tool that paired the agent runs it (GAT-68): Claude Code, Codex or Cursor.
    if (how.tool === "codex") return await runCodex(run);
    if (how.tool === "cursor") return await runCursor(run, exec);
    return await runClaude(run);
  },
  newId: () => crypto.randomUUID(),
});

/** The app's own prompt, with the facts Wake adds at its foot. */
export function composePrompt(
  run: Run,
  summons: Summons,
  sessionId: string | null,
  followUp?: string,
): string {
  // Cleaned whole: the app's ref and URL reach the terminal in herdr too.
  return plainText(
    [
      run.prompt.trim(),
      "",
      `Summons ${summons.id}: ${summons.kind}, ${summons.target.ref} (${summons.target.url}).`,
      ...(followUp
        ? [
            `This follows up your earlier run on ${summons.target.ref}, ${followUp}: you are in its session and worktree, so what you did and said there is yours to build on.`,
          ]
        : []),
      ...(sessionId ? [`Session ${sessionId}.`] : []),
    ].join("\n"),
  );
}

/** Well inside the day an app waits before it fails a claim it hears nothing of. */
export const HEARTBEAT_MS = 4 * 60 * 60_000;

export type RunOptions = {
  config: Config;
  paths: Paths;
  deps: RunDeps;
  onStart: (s: Started) => void;
  /** Tells the app the run started (`wake:started`), and again while it goes; false when it can't hear it. */
  report?: (run: RunReport) => Promise<boolean>;
  /** How often a run going on says so again; every four hours when absent. */
  heartbeatMs?: number;
  /** Each step of the run, for the listener's log. */
  onEvent?: (line: string) => void;
  /** Aborted when its owner stops the run (`wakectl stop`). */
  signal?: AbortSignal;
  /** When a run in herdr stops on a question for its owner, and when it goes on. */
  onWaiting?: (waiting: Waiting | null) => void;
  /** The config as it is now, asked right before an incident's agent starts. */
  readConfig?: () => Promise<Config>;
  /** What is left of an incident's time, and commands for after it (incident-run.ts). */
  left?: () => number;
  last?: Exec;
  /** Sends what Wake saw of a check's test (`wake:prove`), and hears of the folders it works in for that. */
  prove?: (proof: Proof) => Promise<Taken | null>;
  onFolders?: (folders: string[]) => void;
  /** The clone whose branch this run has to itself; null when there was none. */
  held?: string | null;
};

/** How long an incident's run waits for the app to say it heard of it. */
const REPORT_MS = 15_000;

export async function runSummons(
  summons: Summons,
  run: Run,
  app: PairedApp,
  o: RunOptions,
): Promise<Outcome> {
  return await inOneStretch(summons, o, async (inner) => {
    // A check has a folder of its own, so it waits for no run on the branch.
    if (!summons.repo || !summons.branch) return await runOne(summons, run, app, inner);
    const { key, held } = await branchTurn(inner, summons.repo, summons.branch);
    return await oneAtATime(key, () => runOne(summons, run, app, { ...inner, held }));
  });
}

async function runOne(summons: Summons, run: Run, app: PairedApp, o: RunOptions): Promise<Outcome> {
  const failed = (reason: string): Outcome => ({ id: summons.id, outcome: "failed", reason });
  // Stopped while it waited its turn on the branch: nothing starts.
  if (o.signal?.aborted) return failed(STOPPED);
  const refusal = await refusedAtOnce(summons, app, o);
  if (refusal) return failed(refusal);
  const tool = toolOf(app) ?? "claude";
  // Before anything is made: a signed-out tool would fail in a second, unexplained.
  const asked = o.deps.signedIn?.(tool) ?? Promise.resolve(null);
  if ((await (o.left ? soon(asked, o.left(), null) : asked)) === false) {
    o.onEvent?.(`${tool} isn't signed in: ${SIGN_IN[tool]}`);
    return failed(signedOutReason(tool));
  }
  const place = await settlePlace(summons, app, tool, o);
  if ("refused" in place) return failed(place.refused);
  try {
    return await runAt(place, tool, summons, run, app, o);
  } finally {
    await cleanUp(summons, app, place, o);
  }
}

async function runAt(
  place: RunPlace,
  tool: AgentTool,
  summons: Summons,
  run: Run,
  app: PairedApp,
  o: RunOptions,
): Promise<Outcome> {
  const { cwd, clone, defaultBranch, note } = place;
  const role = incidentRole(summons);
  const check = role === "check" ? summons.commit : undefined;
  if (tool === "codex" && defaultBranch && (await codexSettingsIn(cwd))) {
    return {
      id: summons.id,
      outcome: "failed",
      reason:
        "The branch has its own .codex settings, which Codex would load, so Wake won't run Codex on it.",
    };
  }
  const guarded: Guarded = (await o.deps.guard?.({
    tool,
    app,
    cwd,
    ...(summons.repo && summons.branch && defaultBranch
      ? { repo: { name: summons.repo, branch: summons.branch, defaultBranch, clone, note } }
      : {}),
    // No branch: the record names one that doesn't exist, and that this is a check.
    ...(summons.repo && check && defaultBranch
      ? {
          repo: {
            name: summons.repo,
            branch: `wake-check-${check.slice(0, 12)}`,
            defaultBranch,
            clone,
            check,
          },
        }
      : {}),
  })) ?? { readDenials: [], writeDenials: [], mcpRefused: false };
  if (guarded.mcpRefused) {
    o.onEvent?.(
      `the MCP server ${app.mcpServer ?? app.app} points at ${guarded.elsewhere ?? "another app"}, not ${app.domain}: this run may not use it`,
    );
  }
  const attempt = role
    ? takeAttempt(o.paths.attempts, attemptKey(app, summons), MOST_ATTEMPTS, Date.now())
    : null;
  if (role && attempt === null) {
    return { id: summons.id, outcome: "failed", reason: outOfAttempts(summons) };
  }
  // A follow-up on the same ask continues the run that answered the last one
  // (the owner's call, 2026-10-25): its session, in its worktree, and in
  // herdr its tab while that is open. Only when there is none to continue
  // does a new session start, so follow-ups don't pile up as new agents.
  // A check is always new: what an earlier session made of the fix isn't its to know.
  const earlier = check
    ? undefined
    : lastRunOn(await readHistory(o.paths.history), {
        app: app.app,
        domain: app.domain,
        ref: summons.target.ref,
        tool,
        cwd,
        now: Date.now(),
      });
  const sessionId = earlier?.sessionId ?? o.deps.newId();
  // Claude Code takes Wake's session id; Codex and Cursor pick their own and
  // say it, except in a follow-up, whose session is known from the start.
  const ours = tool === "claude" || earlier !== undefined;
  const name = earlier?.name ?? runName(sessionId);
  if (earlier) o.onEvent?.(`a follow-up: continuing ${name}'s session`);
  // Settled before it starts, so the state says where it runs from the first
  // write: `wakectl open` shows a herdr run's tab, never a second process.
  // An incident's run is always headless: in herdr it could stop on a question nobody is there for.
  const watched = o.config.run === "herdr" && !role;
  const herdr = watched && (await o.deps.herdrUp());
  if (watched && !herdr) {
    o.onEvent?.("herdr is not running, so this run is headless");
  }
  o.onStart({ sessionId: ours ? sessionId : "", cwd, tool, name, herdr });
  let said: RunReport = { name, tool, ...(ours ? { session: sessionId } : {}) };
  const reported = o.report?.(said) ?? Promise.resolve(false);
  const acknowledged = role ? await soon(reported, REPORT_MS, false) : await reported;
  // The app fails a claim it hears nothing of for a day (wake/v1, "A summons's
  // life"), so a long run says it is still going every few hours.
  const beat = o.report
    ? setInterval(() => void o.report?.(said).catch(() => false), o.heartbeatMs ?? HEARTBEAT_MS)
    : undefined;
  beat?.unref?.();
  const model = o.config.models[tool];
  // Codex doesn't say which model it began on, so the log says what was asked for.
  if (model) o.onEvent?.(`model: ${describeModel(tool, model)}`);
  let result: ClaudeResult;
  try {
    const schema = join(o.paths.home, "check-answer.json");
    if (check) await oneAtATime(schema, () => writeJson(schema, ANSWER_SCHEMA));
    // The last thing awaited before the agent starts.
    const refusal = await refusedAtLast(summons, app, o);
    if (refusal) return { id: summons.id, outcome: "failed", reason: refusal };
    result = await o.deps.claude(
      {
        // A check starts outside what it reads (check-worktree.ts).
        cwd: place.desk ?? cwd,
        sessionId,
        ...(earlier ? { resume: true } : {}),
        tool,
        acknowledged,
        onSession: (id) => {
          o.onStart({ sessionId: id, cwd, tool, name, herdr });
          said = { name, tool, session: id };
          void o.report?.(said);
        },
        prompt: composePrompt(run, summons, ours ? sessionId : null, earlier ? name : undefined),
        mcpServer: app.mcpServer ?? app.app,
        ...(guarded.mcpRefused ? { mcpRefused: true } : {}),
        ...(guarded.readDenials.length > 0 ? { readDenials: guarded.readDenials } : {}),
        ...(guarded.writeDenials.length > 0 ? { writeDenials: guarded.writeDenials } : {}),
        ...(guarded.signIn ? { signIn: guarded.signIn } : {}),
        ...(guarded.bin ? { bin: guarded.bin } : {}),
        defaultBranch,
        ...(summons.branch ? { branch: summons.branch } : {}),
        extraAllowedTools: o.config.extraAllowedTools,
        timeoutMs: o.left?.() ?? minutesFor(o.config, summons) * 60_000,
        ...(check ? { check: checkAsked(summons, cwd, guarded.servers, schema) } : {}),
        ...(role === "fix" && summons.commit && attempt !== null
          ? { incident: { commit: summons.commit, attempt, most: MOST_ATTEMPTS } }
          : {}),
        name: runTitle(summons.target.ref, name),
        runName: name,
        // `auto` lets Codex approve a way past its sandbox; a check has none.
        permissionMode: check ? "acceptEdits" : o.config.permissionMode,
        ...(model ? { model } : {}),
        trustFolder: o.config.trustCodexWorktrees,
        ...(o.onEvent ? { onEvent: o.onEvent } : {}),
        ...(o.signal ? { signal: o.signal } : {}),
        ...(o.onWaiting ? { onWaiting: o.onWaiting } : {}),
      },
      { mode: herdr ? "herdr" : "headless", ref: summons.target.ref, tool },
    );
  } catch (error) {
    if (attempt !== null && error instanceof CannotList) {
      giveAttemptBack(o.paths.attempts, attemptKey(app, summons));
    }
    throw error;
  } finally {
    clearInterval(beat);
  }
  // Codex can neither commit nor reach the network in its sandbox, so Wake does (finish/finish.ts).
  // Never for a check: it has no branch, and nothing of its own to keep.
  let finished: Finished | undefined;
  if (tool === "codex" && defaultBranch && !check && !o.signal?.aborted) {
    finished = await o.deps.finish?.(cwd, { ok: result.ok, name, signal: o.signal });
    for (const line of finished?.lines ?? []) o.onEvent?.(line);
    if (result.ok && finished?.failed) result = { ok: false, reason: finished.failed };
  }
  if (check && result.ok) return await outcomeOfCheck(summons, result, app, place, o);
  if (result.ok && !o.signal?.aborted) return { id: summons.id, outcome: "done" };
  // A tool ended by `wakectl stop` exits like a failure; the app hears why,
  // and what Wake had already committed or sent.
  const reason = o.signal?.aborted
    ? [STOPPED, finished?.reached].filter(Boolean).join(" ")
    : result.reason;
  return { id: summons.id, outcome: "failed", ...(reason ? { reason } : {}) };
}
