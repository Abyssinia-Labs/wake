// One summons, from a won claim to an outcome: find the clone, prepare the
// worktree (or a room, when there is no repository), start Claude Code.
import { attemptsMade, takeAttempt } from "./attempts";
import { removeCheck, stillAt } from "./check-worktree";
import { type ClaudeResult, type ClaudeRun, runClaude } from "./claude";
import { codexSettingsIn } from "./codex-trust";
import { type Config, type PairedApp, type Paths, paths, type RunMode } from "./config";
import {
  type AgentTool,
  type Outcome,
  plainText,
  type Run,
  type RunReport,
  type Summons,
} from "./contract";
import type { Exec } from "./exec";
import { herdrRunning, runInHerdr } from "./herdr";
import type { Waiting } from "./herdr-waiting";
import { lastRunOn, readHistory } from "./history";
import {
  attemptKey,
  incidentRefusal,
  incidentRole,
  MOST_ATTEMPTS,
  minutesFor,
  outOfAttempts,
} from "./incidents";
import { messageOf } from "./log";
import { forgetWorktree } from "./made";
import { describeModel } from "./models";
import { type Guard, type Guarded, pushAfterRun, realGuard } from "./run-guard";
import { runName, runTitle } from "./run-name";
import { type RunPlace, settlePlace } from "./run-place";
import { runCodex } from "./runners/codex";
import { runCursor } from "./runners/cursor";
import { STOPPED } from "./stop";
import { SIGN_IN, signedOutReason, toolSignedIn } from "./tool-signin";
import { toolOf } from "./tools";
import { NO_VERDICT, readVerdict, verdictReason } from "./verdict";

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
  /** Pushes a Codex run's branch after it ends, saying what it did (run-tools.ts). */
  pushAfter?: (cwd: string) => Promise<string | null>;
  /** Whether the tool is signed in; null when it doesn't say (tool-signin.ts). */
  signedIn?: (tool: AgentTool) => Promise<boolean | null>;
};

export const realDeps = (exec: Exec, fences: string = paths().fences): RunDeps => ({
  exec,
  guard: realGuard(fences),
  pushAfter: (cwd) => pushAfterRun(exec, fences, cwd),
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

// One run per branch at a time: two would share a worktree, and each would
// commit over the other's work. A second waits for the first.
const branches = new Map<string, Promise<unknown>>();

export async function oneAtATime<T>(key: string, work: () => Promise<T>): Promise<T> {
  const before = branches.get(key) ?? Promise.resolve();
  const mine = before.catch(() => undefined).then(work);
  branches.set(key, mine);
  try {
    return await mine;
  } finally {
    if (branches.get(key) === mine) branches.delete(key);
  }
}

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
};

export async function runSummons(
  summons: Summons,
  run: Run,
  app: PairedApp,
  o: RunOptions,
): Promise<Outcome> {
  // A check has a folder of its own, so it waits for no run on the branch.
  if (!summons.repo || !summons.branch) return await runOne(summons, run, app, o);
  return await oneAtATime(`${summons.repo.toLowerCase()}#${summons.branch}`, () =>
    runOne(summons, run, app, o),
  );
}

async function runOne(summons: Summons, run: Run, app: PairedApp, o: RunOptions): Promise<Outcome> {
  const failed = (reason: string): Outcome => ({ id: summons.id, outcome: "failed", reason });
  // Stopped while it waited its turn on the branch: nothing starts.
  if (o.signal?.aborted) return failed(STOPPED);
  const refusal = incidentRefusal(o.config, app, summons);
  if (refusal) return failed(refusal);
  const role = incidentRole(summons);
  if (role && (await attemptsMade(o.paths.attempts, attemptKey(app, summons))) >= MOST_ATTEMPTS) {
    return failed(outOfAttempts(summons));
  }
  const tool = toolOf(app) ?? "claude";
  // Before anything is made: a signed-out tool would fail in a second, unexplained.
  if ((await o.deps.signedIn?.(tool)) === false) {
    o.onEvent?.(`${tool} isn't signed in: ${SIGN_IN[tool]}`);
    return failed(signedOutReason(tool));
  }
  const place = await settlePlace(summons, app, tool, o);
  if ("refused" in place) return failed(place.refused);
  if (role !== "check") return await runAt(place, tool, summons, run, app, o);
  try {
    return await runAt(place, tool, summons, run, app, o);
  } finally {
    // Its own folder, with nothing in it to keep (check-worktree.ts).
    await removeCheck(o.deps.exec, place.clone, place.cwd)
      .then(() => forgetWorktree(o.paths.made, place.cwd))
      .catch((error) => o.onEvent?.(`the check's folder stays for now: ${messageOf(error)}`));
  }
}

async function runAt(
  { cwd, clone, defaultBranch }: RunPlace,
  tool: AgentTool,
  summons: Summons,
  run: Run,
  app: PairedApp,
  o: RunOptions,
): Promise<Outcome> {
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
      ? { repo: { name: summons.repo, branch: summons.branch, defaultBranch, clone } }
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
    ? await takeAttempt(o.paths.attempts, attemptKey(app, summons), MOST_ATTEMPTS, Date.now())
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
  const acknowledged = (await o.report?.(said)) ?? false;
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
    result = await o.deps.claude(
      {
        cwd,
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
        timeoutMs: minutesFor(o.config, summons) * 60_000,
        ...(check ? { check: { commit: check, others: guarded.mcpOthers ?? [] } } : {}),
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
  } finally {
    clearInterval(beat);
  }
  // Codex has no network in its sandbox, so Wake pushes what it committed (runners/codex.ts).
  // Never a check: it has no branch, and nothing of its own to push.
  if (tool === "codex" && defaultBranch && !check && !o.signal?.aborted) {
    const pushed = await o.deps.pushAfter?.(cwd);
    if (pushed) o.onEvent?.(pushed);
  }
  if (check && result.ok && !o.signal?.aborted) {
    const verdict = readVerdict(result.said, check);
    if (!verdict || !(await stillAt(o.deps.exec, clone, cwd, check))) {
      return { id: summons.id, outcome: "failed", reason: NO_VERDICT };
    }
    return { id: summons.id, outcome: "done", reason: verdictReason(verdict, check, cwd) };
  }
  if (result.ok) return { id: summons.id, outcome: "done" };
  // A tool ended by `wakectl stop` exits like a failure; the app hears why.
  const reason = o.signal?.aborted ? STOPPED : result.reason;
  return { id: summons.id, outcome: "failed", ...(reason ? { reason } : {}) };
}
