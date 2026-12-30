// An incident's runs (WAK-31, WAK-32; the spec's "Incidents"): something
// broke, and the app asks for a fix with nobody pressing anything. So they
// have rules of their own: the machine's owner consents to each repository,
// Claude Code writes the fix and Codex checks it, one slot is kept free for
// them, and an incident gets two attempts. Pure, so each rule is tested
// without a run.

import { approveLine, incidentsLine } from "./commands/repos";
import { NO_COMMIT } from "./commit";
import { type Config, incidentsAllowed, type PairedApp, repoApproved } from "./config";
import { INCIDENT, INCIDENT_CHECK, isIncidentKind, type Summons } from "./contract";
import { TOOL_NAMES, toolOf } from "./tools";

/** Fixes an incident may have, and checks one commit of a fix may have: the second is for a run cut off. */
export const MOST_ATTEMPTS = 2;

/** What an incident's run is for; null for an ordinary run. */
export function incidentRole(summons: Pick<Summons, "kind">): "fix" | "check" | null {
  if (summons.kind === INCIDENT) return "fix";
  return summons.kind === INCIDENT_CHECK ? "check" : null;
}

/** Why this machine won't run an incident's summons, in words for the app; null when it will, or it is no incident. */
export function incidentRefusal(
  config: Config,
  app: Pick<PairedApp, "domain" | "tool" | "agent">,
  summons: Summons,
): string | null {
  if (!isIncidentKind(summons.kind)) return null;
  const role = incidentRole(summons);
  if (!role) return `This Wake doesn't know incidents of kind ${summons.kind}. Update Wake.`;
  if (!summons.repo) return "An incident names the repository to work in, and this one doesn't.";
  if (!repoApproved(config, app.domain, summons.repo)) {
    return `This machine hasn't approved ${summons.repo.toLowerCase()} for ${app.domain}. To let runs work there: ${approveLine(app.domain, summons.repo)}`;
  }
  if (!incidentsAllowed(config, app.domain, summons.repo)) {
    return `Incidents may not start runs in ${summons.repo.toLowerCase()} on this machine. Its owner can allow them: ${incidentsLine(app.domain, summons.repo)}`;
  }
  const tool = toolOf(app) ?? "claude";
  const wanted = role === "fix" ? "claude" : "codex";
  if (tool !== wanted) {
    const why =
      tool === "cursor" ? " Cursor's sandbox doesn't hide credentials, so it runs neither." : "";
    return `${TOOL_NAMES[wanted]} ${role === "fix" ? "writes an incident's fix" : "checks an incident's fix"}, and this agent runs in ${TOOL_NAMES[tool]}.${why}`;
  }
  if (!summons.commit) return NO_COMMIT;
  if (role === "check" && (!summons.base || summons.base === summons.commit)) return NO_BASE;
  return null;
}

const NO_BASE =
  "A check names the version that broke as its base, by its whole commit id, and this one doesn't.";

/**
 * The slots ordinary runs leave free: one once an incident could start here,
 * and none before, so nothing changes for an owner who never consented. An
 * owner who chose one run at once keeps that; an incident is then next.
 */
export function incidentSlots(config: Config): number {
  if (config.maxRuns < 2) return 0;
  const possible = Object.values(config.apps).some((app) =>
    (config.repos[app.domain] ?? []).some((repo) => incidentsAllowed(config, app.domain, repo)),
  );
  return possible ? 1 : 0;
}

/** An incident as the app names it. */
export function incidentOf(app: Pick<PairedApp, "domain">, summons: Summons): string {
  return `${app.domain} ${summons.target.kind} ${summons.target.ref}`;
}

/**
 * What an incident's attempts are counted under: a fix by its incident, a
 * check by what it reads. The app words the incident's name, so checks
 * counted by it could go on for ever.
 */
export function attemptKey(app: Pick<PairedApp, "domain">, summons: Summons): string {
  return summons.kind === INCIDENT_CHECK
    ? `check ${summons.repo?.toLowerCase()} ${summons.commit}`
    : incidentOf(app, summons);
}

export function outOfAttempts(summons: Pick<Summons, "kind">): string {
  return summons.kind === INCIDENT_CHECK
    ? `This commit has had its ${MOST_ATTEMPTS} checks on this machine. It needs a person.`
    : `This incident has had its ${MOST_ATTEMPTS} attempts on this machine. It needs a person.`;
}

/** An incident's run is stopped sooner than others, and never later. */
export function minutesFor(config: Config, summons: Pick<Summons, "kind">): number {
  return incidentRole(summons)
    ? Math.min(config.incidentTimeoutMinutes, config.runTimeoutMinutes)
    : config.runTimeoutMinutes;
}
