// `wakectl listen`: what the LaunchAgent runs. It connects every paired app,
// hands their summonses to the scheduler, and looks at the config every
// half minute, so a `wakectl pair` or `forget` takes effect without a
// restart.
import { existsSync } from "node:fs";
import { activityIn } from "./activity";
import { recordAsked } from "./asked";
import { type Config, keepPrivate, loadConfig, paths } from "./config";
import { isIncidentKind } from "./contract";
import { dailyLedger } from "./daily-ledger";
import { exec } from "./exec";
import { agentName, agentOpen } from "./herdr";
import { type RunRecord, readHistory, recordRun } from "./history";
import { sweepLeft } from "./incident-run";
import { incidentRefusal, incidentSlots } from "./incidents";
import { becomeListener } from "./listener-lock";
import { messageOf, note } from "./log";
import { listenerMerges } from "./merge/listener";
import { connectPlace, type LivePlace } from "./place";
import { sweepFolders } from "./prove/places";
import { realDeps, runSummons } from "./run";
import { endAll, endLeftovers } from "./run-groups";
import { type Place, Scheduler } from "./scheduler";
import { keychain } from "./secrets";
import { type ListenerState, type RunState, writeState } from "./state";
import { takeStops } from "./stop";
import { tidyWorktrees } from "./tidy";
import { programOf, TOOL_NAMES, toolInstalled, toolOf } from "./tools";
import { waitingTeller, withWaiting } from "./waiting";

const RECONCILE_MS = 30_000;
// Run worktrees that are finished with go (tidy.ts): a while after start, then four times a day.
const TIDY_FIRST_MS = 2 * 60_000;
const TIDY_MS = 6 * 60 * 60_000;
/** How long a run has to end by itself when the listener stops: launchd gives the whole stop 20 seconds. */
const LAST_GRACE_MS = 5_000;
const WAKE_STOPPED = "Wake stopped before the run finished.";

export async function listen(): Promise<void> {
  const p = paths();
  becomeListener(p);
  await keepPrivate(p);
  const left = await endLeftovers(p.groups).catch((e) => {
    note(`Could not end the runs an earlier listener left: ${messageOf(e)}`);
    return 0;
  });
  if (left > 0) note(`Ended ${left} run${left === 1 ? "" : "s"} an earlier listener left behind.`);
  await sweepLeft(note);
  const deps = realDeps(exec, p.fences);
  const startedAt = Date.now();
  const live = new Map<string, LivePlace>();
  // Keyed by domain, holding the pairing's `pairedAt`: a new `wakectl pair`
  // changes it, which is how a refused or re-keyed place gets another try.
  const unpaired = new Map<string, number>();
  const pairings = new Map<string, number>();
  // Pairings whose tool is not installed here, by key, with the program: not
  // connected, so nothing is claimed that this machine cannot run.
  const missing = new Map<string, string>();
  const runs = new Map<string, RunState>();
  // Runs under way and the place that claimed each, so stopping can finish them.
  const active = new Map<string, Place>();
  // Each run's own stop, for `wakectl stop` (stop.ts), by summons.
  const stoppers = new Map<string, AbortController>();
  let config: Config = await loadConfig();
  let stopping = false;

  const takeStopRequests = async (): Promise<void> => {
    for (const id of await takeStops(p.stops)) {
      const stopper = stoppers.get(id);
      if (!stopper) continue;
      note(`Stopping ${runs.get(id)?.name ?? id}: its owner asked (wakectl stop).`);
      stopper.abort();
    }
  };
  const stopRequested = (): void => {
    takeStopRequests().catch((e) => note(`Could not take stop requests: ${messageOf(e)}`));
  };

  const save = async (): Promise<void> => {
    const apps: ListenerState["apps"] = {};
    for (const [domain, app] of Object.entries(config.apps)) {
      apps[domain] = {
        agent: app.agent.name,
        connected: live.get(domain)?.connected() ?? false,
        unpaired: unpaired.has(domain),
        ...(missing.has(domain) ? { missing: missing.get(domain) } : {}),
      };
    }
    const state: ListenerState = {
      pid: process.pid,
      startedAt,
      updatedAt: Date.now(),
      apps,
      runs: [...runs.values()],
    };
    await writeState(p.state, state).catch((e) => note(`Could not write state: ${messageOf(e)}`));
  };

  /** Kept by name for `wakectl open`, after the run is gone from the state. */
  const keep = (run: RunRecord): Promise<void> =>
    recordRun(p.history, run).catch((e) => note(`Could not record the run: ${messageOf(e)}`));

  // Each run's steps, for a program that shows them; a run's file goes when the history lets the run go.
  const activity = activityIn(p.activity);
  const step = (app: string, summons: string, line: string): void => {
    void activity
      .append(app, summons, line)
      .catch((e) => note(`Could not keep a step of ${summons}: ${messageOf(e)}`));
  };
  const forgetOld = async (): Promise<void> => {
    await activity
      .prune(await readHistory(p.history))
      .catch((e) => note(`Could not prune run steps: ${messageOf(e)}`));
  };

  const scheduler = new Scheduler({
    // The config is read again every half minute (reconcile).
    maxRuns: () => config.maxRuns,
    perAppPerDay: () => config.runsPerAppPerDay,
    incidents: {
      is: (summons) => isIncidentKind(summons.kind),
      slots: () => incidentSlots(config),
      perAppPerDay: () => config.incidentRunsPerAppPerDay,
      refusal: (domain, summons) => {
        const app = config.apps[domain];
        return app ? incidentRefusal(config, app, summons) : null;
      },
    },
    ledger: dailyLedger(p.daily),
    isPaused: () => stopping || existsSync(p.paused),
    note,
    work: async (place, summons, run) => {
      const app = config.apps[place.domain];
      if (!app) return { id: summons.id, outcome: "failed", reason: "Wake was unpaired mid-run." };
      active.set(summons.id, place);
      const stopper = new AbortController();
      stoppers.set(summons.id, stopper);
      const tellApp = waitingTeller((waiting) => place.waiting(summons.id, waiting));
      try {
        const outcome = await runSummons(summons, run, app, {
          config,
          paths: p,
          deps,
          signal: stopper.signal,
          readConfig: loadConfig,
          onEvent: (line) => {
            note(`${summons.target.ref}: ${line}`);
            step(app.app, summons.id, line);
          },
          onStart: ({ sessionId, cwd, tool, name, herdr }) => {
            const known = runs.get(summons.id);
            note(
              known
                ? `${summons.target.ref} (${name}): ${TOOL_NAMES[tool]} session ${sessionId}`
                : `Started ${summons.target.ref} as ${name} in ${TOOL_NAMES[tool]}${sessionId ? `, session ${sessionId},` : ""} in ${cwd}.`,
            );
            const now = {
              app: app.app,
              domain: app.domain,
              ref: summons.target.ref,
              sessionId,
              cwd,
              tool,
              name,
              startedAt: known?.startedAt ?? Date.now(),
              summons: summons.id,
              url: summons.target.url,
              herdr,
            };
            // A session id learnt later keeps a question the run waits on.
            runs.set(summons.id, withWaiting(now, known?.waiting ?? null));
            void keep({ ...now, summons: summons.id });
            void save();
          },
          report: (run) => place.started(summons.id, run),
          prove: (proof, signal) => place.prove(summons.id, proof, signal),
          picture: (jpeg, signal) => place.picture(summons.id, jpeg, signal),
          // What it asks stays here, in the state file and the log; the app hears only that it waits.
          onWaiting: (waiting) => {
            const known = runs.get(summons.id);
            if (known) runs.set(summons.id, withWaiting(known, waiting));
            void save();
            void tellApp(waiting !== null);
          },
        });
        const ran = runs.get(summons.id);
        if (ran?.name) {
          void keep({
            ...ran,
            name: ran.name,
            tool: ran.tool ?? "claude",
            summons: summons.id,
            finishedAt: Date.now(),
            outcome: outcome.outcome,
          }).then(forgetOld);
        }
        // Ended by the stop below, not by its owner.
        const cut = stopping && outcome.outcome === "failed";
        return cut ? { ...outcome, reason: WAKE_STOPPED } : outcome;
      } finally {
        active.delete(summons.id);
        stoppers.delete(summons.id);
        runs.delete(summons.id);
        void save();
      }
    },
  });

  const merges = listenerMerges(p, () => stopping);

  const disconnect = async (domain: string): Promise<void> => {
    scheduler.drop(domain);
    await live.get(domain)?.close();
    live.delete(domain);
    pairings.delete(domain);
  };

  const reconcile = async (): Promise<void> => {
    config = await loadConfig();
    for (const domain of [...live.keys()]) {
      const app = config.apps[domain];
      if (!app) {
        await disconnect(domain);
        note(`Forgot ${domain}.`);
      } else if (pairings.get(domain) !== app.pairedAt) {
        await disconnect(domain);
      }
    }
    for (const domain of [...unpaired.keys()]) {
      if (unpaired.get(domain) !== config.apps[domain]?.pairedAt) unpaired.delete(domain);
    }
    for (const [domain, app] of Object.entries(config.apps)) {
      if (live.has(domain) || unpaired.has(domain)) continue;
      const tool = toolOf(app);
      if (!tool) {
        if (!missing.has(domain)) {
          note(`No tool runs ${app.agent.name} on this machine, so ${domain} is not listened to.`);
        }
        missing.set(domain, "no tool");
        continue;
      }
      if (!(await toolInstalled(exec, tool))) {
        if (!missing.has(domain)) {
          note(
            `${TOOL_NAMES[tool]} (${programOf(tool)}) isn't installed, so ${domain} for ${app.agent.name} is not listened to.`,
          );
        }
        missing.set(domain, programOf(tool));
        continue;
      }
      missing.delete(domain);
      const key = await keychain.get(domain);
      if (!key) {
        note(`No key for ${domain} on this machine; pair it again.`);
        unpaired.set(domain, app.pairedAt);
        continue;
      }
      pairings.set(domain, app.pairedAt);
      live.set(
        domain,
        connectPlace(
          app,
          key,
          {
            onList: (place, summonses) => {
              // What the app asks for, so setup offers those repositories first.
              const repos = summonses.flatMap((s) => (s.repo ? [s.repo] : []));
              void recordAsked(p.asked, app.domain, repos).catch((e) =>
                note(`Could not record the repositories asked for: ${messageOf(e)}`),
              );
              scheduler.offer(place, summonses);
            },
            onUnpaired: (d) => {
              unpaired.set(d, app.pairedAt);
              note(`${d} refused this place: it was forgotten or ${app.agent.name} was stopped.`);
              // Not from inside the client's own auth callback.
              queueMicrotask(() => void disconnect(d));
            },
            note,
          },
          domain,
        ),
      );
      note(`Listening to ${app.domain} for ${app.agent.name} (${TOOL_NAMES[tool]}).`);
    }
    scheduler.poke();
    merges.look(config, live);
    await save();
  };

  const tick = (): void => {
    reconcile().catch((e) => note(`Could not reload: ${messageOf(e)}`));
    // A request made while no signal reached the listener is taken here.
    stopRequested();
  };

  const stop = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    note(`Stopping on ${signal}.`);
    // A run cut off here would otherwise show as under way on its ticket for good.
    const told = [...active].map(([id, place]) =>
      place
        .finish({ id, outcome: "failed", reason: WAKE_STOPPED })
        .catch((e) => note(`Could not report ${id}: ${messageOf(e)}`)),
    );
    // Nothing goes on that nobody watches any more. One in herdr is on its
    // owner's screen, in a program of herdr's: that stays.
    for (const [id, stopper] of stoppers) if (!runs.get(id)?.herdr) stopper.abort();
    await Promise.all([
      endAll(LAST_GRACE_MS),
      Promise.race([Promise.all(told), Bun.sleep(LAST_GRACE_MS)]),
    ]);
    await Promise.all([...live.keys()].map(disconnect));
    process.exit(0);
  };
  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));
  // `wakectl stop` leaves its request, then wakes the listener with this.
  process.on("SIGUSR2", stopRequested);

  note(`Wake ${process.pid} listening, ${config.maxRuns} runs at most.`);
  await reconcile();
  if (Object.keys(config.apps).length === 0) note("Nothing paired yet: run wakectl pair.");
  setInterval(tick, RECONCILE_MS);

  const tidy = async (): Promise<void> => {
    await sweepFolders(exec, p.desks);
    const done = await tidyWorktrees(
      {
        paths: p,
        history: await readHistory(p.history),
        inUse: new Set([...runs.values()].map((run) => run.cwd)),
      },
      {
        exec,
        now: Date.now(),
        herdrOpen: (run) => agentOpen(exec, agentName(run.ref, run.sessionId)),
        clones: p.clones,
        fences: p.fences,
      },
    );
    for (const { path, why } of done.removed) note(`Removed the worktree ${path}: ${why}.`);
  };
  const tidyNow = (): void =>
    void tidy().catch((e) => note(`Could not tidy worktrees: ${messageOf(e)}`));
  setTimeout(tidyNow, TIDY_FIRST_MS);
  setInterval(tidyNow, TIDY_MS);
}
