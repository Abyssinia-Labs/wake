// One summons, from a won claim to an outcome: find the clone, prepare the
// worktree (or a room, when there is no repository), start Claude Code.
import { mkdir, realpath } from "node:fs/promises";
import { join, relative } from "node:path";
import { readyForCodex } from "./branch-repository";
import { type ClaudeResult, type ClaudeRun, runClaude } from "./claude";
import { checkClone } from "./clone-guard";
import { codexSettingsIn } from "./codex-trust";
import { approveLine } from "./commands/repos";
import {
  type Config,
  type PairedApp,
  type Paths,
  paths,
  type RunMode,
  repoApproved,
} from "./config";
import {
  type AgentTool,
  type Outcome,
  plainText,
  type Run,
  type RunReport,
  type Summons,
} from "./contract";
import type { Exec } from "./exec";
import { type Finished, finishCodexRun } from "./finish/finish";
import { herdrRunning, runInHerdr } from "./herdr";
import type { Waiting } from "./herdr-waiting";
import { lastRunOn, readHistory } from "./history";
import { installDependencies } from "./install";
import { madeBranches, madeWorktrees, rememberBranch, rememberWorktree } from "./made";
import { describeModel } from "./models";
import { findClone } from "./repos";
import { type Guard, type Guarded, realGuard } from "./run-guard";
import { runName, runTitle } from "./run-name";
import { runCodex } from "./runners/codex";
import { runCursor } from "./runners/cursor";
import { STOPPED } from "./stop";
import { SIGN_IN, signedOutReason, toolSignedIn } from "./tool-signin";
import { toolOf } from "./tools";
import { isMade, prepareWorktree, worktreeRoot } from "./worktree";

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
    o: { ok: boolean; name: string; signal?: AbortSignal },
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

/**
 * The name of a pairing's room: its domain, not the name the app gives
 * itself, which another domain could give too (the 2026-12-03 review, C1).
 */
export function roomName(app: Pick<PairedApp, "domain">): string {
  return app.domain.replace(/[^A-Za-z0-9.-]/g, "_");
}

/** A room for runs without a repository: the app's own folder, never outside `rooms`. */
export function roomOf(rooms: string, app: string): string {
  const room = join(rooms, app);
  const inside = relative(rooms, room);
  if (!inside || inside.startsWith("..") || inside.includes("/")) {
    throw new Error(`No room for an app named ${JSON.stringify(app)}.`);
  }
  return room;
}

export async function runSummons(
  summons: Summons,
  run: Run,
  app: PairedApp,
  o: Parameters<typeof runOne>[3],
): Promise<Outcome> {
  if (!summons.repo || !summons.branch) return await runOne(summons, run, app, o, null);
  // By clone, not repository: its origin may change, and its worktree is the same one.
  const clone = await findClone(o.deps.exec, summons.repo, o.config.roots);
  const key = clone ? await realpath(join(clone, ".git")) : summons.repo.toLowerCase();
  return await oneAtATime(`${key}#${summons.branch}`, () => runOne(summons, run, app, o, clone));
}

async function runOne(
  summons: Summons,
  run: Run,
  app: PairedApp,
  o: {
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
  },
  /** The clone whose branch this run has to itself. */
  held: string | null,
): Promise<Outcome> {
  // Stopped while it waited its turn on the branch: nothing starts.
  if (o.signal?.aborted) return { id: summons.id, outcome: "failed", reason: STOPPED };
  let cwd: string;
  let defaultBranch: string | undefined;
  let clone = "";
  const tool = toolOf(app) ?? "claude";
  // Before anything is made: a signed-out tool would fail in a second, unexplained.
  if ((await o.deps.signedIn?.(tool)) === false) {
    o.onEvent?.(`${tool} isn't signed in: ${SIGN_IN[tool]}`);
    return { id: summons.id, outcome: "failed", reason: signedOutReason(tool) };
  }

  if (summons.repo && summons.branch) {
    if (!repoApproved(o.config, app.domain, summons.repo)) {
      return {
        id: summons.id,
        outcome: "failed",
        reason: `This machine hasn't approved ${summons.repo.toLowerCase()} for ${app.domain}. To let runs work there: ${approveLine(app.domain, summons.repo)}`,
      };
    }
    clone = (await findClone(o.deps.exec, summons.repo, o.config.roots)) ?? "";
    // Looked for again: its origin may have changed while the run waited its turn.
    if (!clone || clone !== held) {
      return {
        id: summons.id,
        outcome: "failed",
        // The folders searched stay on this machine; the reason goes to the app.
        reason: `No clone of ${summons.repo} in the folders Wake looks in (wakectl status).`,
      };
    }
    await checkClone(o.deps.exec, clone, o.paths.clones);
    if (tool === "codex") await readyForCodex(o.deps.exec, clone, summons.branch);
    const prepared = await prepareWorktree(o.deps.exec, {
      clone,
      branch: summons.branch,
      root: worktreeRoot(tool, clone),
      ours: async (path) => isMade(await madeWorktrees(o.paths.made), path),
      madeBranch: async (branch) =>
        (await (o.deps.madeBranches ?? (() => madeBranches(o.paths.branches)))()).includes(
          `${clone}#${branch}`,
        ),
    });
    ({ cwd, defaultBranch } = prepared);
    await rememberWorktree(o.paths.made, cwd);
    if (prepared.created) await rememberBranch(o.paths.branches, clone, summons.branch);
    await installDependencies(o.deps.exec, cwd, (line) => o.onEvent?.(line));
  } else {
    // No repository: an empty folder per app, with the app's tools only.
    cwd = roomOf(o.paths.rooms, roomName(app));
    await mkdir(cwd, { recursive: true });
  }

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
  })) ?? { readDenials: [], writeDenials: [], mcpRefused: false };
  if (guarded.mcpRefused) {
    o.onEvent?.(
      `the MCP server ${app.mcpServer ?? app.app} points at ${guarded.elsewhere ?? "another app"}, not ${app.domain}: this run may not use it`,
    );
  }
  // A follow-up on the same ask continues the run that answered the last one
  // (the owner's call, 2026-10-25): its session, in its worktree, and in
  // herdr its tab while that is open. Only when there is none to continue
  // does a new session start, so follow-ups don't pile up as new agents.
  const earlier = lastRunOn(await readHistory(o.paths.history), {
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
  const herdr = o.config.run === "herdr" && (await o.deps.herdrUp());
  if (o.config.run === "herdr" && !herdr) {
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
        timeoutMs: o.config.runTimeoutMinutes * 60_000,
        name: runTitle(summons.target.ref, name),
        runName: name,
        permissionMode: o.config.permissionMode,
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
  // Codex can neither commit nor reach the network in its sandbox, so Wake does (finish/finish.ts).
  let finished: Finished | undefined;
  if (tool === "codex" && defaultBranch && !o.signal?.aborted) {
    const signal = o.signal ? { signal: o.signal } : {};
    finished = await o.deps.finish?.(cwd, { ok: result.ok, name, ...signal });
    for (const line of finished?.lines ?? []) o.onEvent?.(line);
    if (result.ok && finished?.failed) result = { ok: false, reason: finished.failed };
  }
  if (result.ok && !o.signal?.aborted) return { id: summons.id, outcome: "done" };
  // A tool ended by `wakectl stop` exits like a failure; the app hears why,
  // and what Wake had already committed or sent.
  const reason = o.signal?.aborted
    ? [STOPPED, finished?.reached].filter(Boolean).join(" ")
    : result.reason;
  return { id: summons.id, outcome: "failed", ...(reason ? { reason } : {}) };
}
