// `wakectl pair <domain> <code>` and `wakectl forget <domain>`. The code
// comes from the agent itself (the pattern's "Places"): it asked its app
// for one over its own connection, so the place is that agent's.
//
// A machine can run several agents of one app, Claude Code's and Codex's
// say, so a pairing is keyed by the domain and its agent (GAT-68). One made
// before that is keyed by the domain alone and goes on working; pairing the
// same agent again replaces it.
import { access } from "node:fs/promises";
import { hostname } from "node:os";
import { type Config, changeConfig, domainKey, loadConfig, type PairedApp } from "../config";
import { AGENT_TOOLS, type AgentTool } from "../contract";
import { daemonFor } from "../daemon";
import { exec } from "../exec";
import { discover, forgetPlace, isUnpaired, pairPlace } from "../http";
import { say } from "../log";
import { mcpOwner } from "../mcp-owner";
import { forgetUnlisted } from "../prove/access";
import { keychain } from "../secrets";
import { programOf, TOOL_NAMES, toolInstalled, toolOf } from "../tools";
import { bold, cyan, dim, mark, spin } from "../ui";

/** The config's key for one agent of one app: readable in logs, unique per agent. */
export function pairingKey(domain: string, agent: { id: string; name: string }): string {
  const slug =
    agent.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "agent";
  return `${domain}/${slug}-${agent.id.slice(0, 6)}`;
}

/**
 * The domain that already pairs an app of this name, when it is another one.
 * An app names itself at pairing, and runs use the MCP server, the room and
 * the follow-ups of that name: a second domain that takes a paired app's
 * name would take those too (the 2026-12-03 review, C1).
 */
export function nameTakenBy(config: Config, host: string, app: string): string | null {
  const wanted = app.toLowerCase();
  for (const paired of Object.values(config.apps)) {
    if (paired.domain !== host && paired.app.toLowerCase() === wanted) return paired.domain;
  }
  return null;
}

/** The pairings a name means: every one of a domain, the one with that key, or an agent's. */
export function pairingsOf(config: Config, name: string): [string, PairedApp][] {
  const host = domainKey(name);
  const agent = name.trim().toLowerCase();
  return Object.entries(config.apps).filter(
    ([key, app]) =>
      app.domain === host || key === name || key === host || app.agent.name.toLowerCase() === agent,
  );
}

export async function pair(domain: string, code: string, toolFlag?: string): Promise<void> {
  const host = domainKey(domain);
  let forced: AgentTool | undefined;
  if (toolFlag !== undefined) {
    forced = AGENT_TOOLS.find((one) => one === toolFlag);
    if (!forced) throw new Error(`--tool is one of ${AGENT_TOOLS.join(", ")}`);
  }
  const discovery = await spin(`Finding Wake on ${host}`, () => discover(domain));
  const paired = await spin(`Pairing this machine (${hostname()})`, () =>
    pairPlace(discovery, code.trim().toUpperCase(), {
      name: hostname(),
      platform: process.platform,
    }),
  );
  const tool = forced ?? paired.agent.tool ?? toolOf({ agent: paired.agent });
  if (!tool) {
    // Nothing here can answer as this agent, so the place is given straight back.
    await spin(`Unpairing ${paired.agent.name}: no tool here runs it`, () =>
      forgetPlace(discovery, paired.placeKey).catch((error: unknown) => {
        if (!isUnpaired(error)) throw error;
      }),
    );
    say(
      `${mark.warn()} ${bold(paired.agent.name)} isn't run by a tool Wake can start, so it was not paired`,
    );
    say(
      dim(
        `  ${paired.app} could not tell which tool asked: ${paired.agent.name} is how the Codex CLI and the ChatGPT app reach it. If you asked from the Codex CLI, get a new code there and pair with --tool codex. Wake can't start the ChatGPT app.`,
      ),
    );
    return;
  }
  const key = pairingKey(host, paired.agent);
  const config = await loadConfig();
  const refuseTaken = (now: Config): void => {
    const taken = nameTakenBy(now, host, paired.app);
    if (!taken) return;
    throw new Error(
      `${host} calls itself ${paired.app}, the name ${taken} is paired under, so Wake didn't pair it. If ${host} really is ${paired.app}, run wakectl forget ${taken} first.`,
    );
  };
  try {
    refuseTaken(config);
  } catch (error) {
    await forgetPlace(discovery, paired.placeKey).catch(() => undefined);
    throw error;
  }
  const owner = await mcpOwner(tool, paired.app, host);
  await keychain.set(key, paired.placeKey);
  // The same agent paired before, under this key or the old domain-only one.
  const replaced = (now: Config): string[] =>
    pairingsOf(now, host)
      .filter(([old, app]) => app.agent.id === paired.agent.id && old !== key)
      .map(([old]) => old);
  let gone: string[] = [];
  changeConfig((now) => {
    // Asked again: another pairing may have taken the name in the meantime.
    refuseTaken(now);
    gone = replaced(now);
    const others = Object.entries(now.apps).filter(([old]) => !gone.includes(old));
    const app: PairedApp = {
      domain: host,
      app: paired.app,
      agent: paired.agent,
      ...(discovery.transport === "convex"
        ? { convexUrl: discovery.convexUrl }
        : { transport: discovery.transport }),
      httpBase: discovery.httpBase,
      pairedAt: Date.now(),
      ...(tool ? { tool } : {}),
    };
    return { ...now, apps: { ...Object.fromEntries(others), [key]: app } };
  });
  for (const old of gone) await keychain.delete(old);

  say(
    `${mark.ok()} Paired with ${bold(paired.app)} as ${bold(paired.agent.name)}, run by ${bold(TOOL_NAMES[tool])}`,
  );
  say(dim("  A mention or an assignment now starts it on this machine."));
  if (!owner.ok) {
    say(
      `${mark.warn()} ${TOOL_NAMES[tool]}'s MCP server ${bold(paired.app)} points at ${owner.elsewhere}, not ${host}: runs for ${host} won't be let use it.`,
    );
  }
  if (!(await toolInstalled(exec, tool))) {
    say(
      `${mark.warn()} ${TOOL_NAMES[tool]} (${programOf(tool)}) isn't installed here, so nothing is claimed for it until it is.`,
    );
  }
  const daemon = daemonFor();
  if (await daemon?.appAgent(exec)) return;
  try {
    await access(daemon?.path ?? "");
  } catch {
    say(
      `${mark.arrow()} Next: ${cyan("wakectl install")} ${dim("to start listening now and at every login")}`,
    );
  }
}

export async function forget(domain: string): Promise<void> {
  const host = domainKey(domain);
  const config = await loadConfig();
  const found = pairingsOf(config, domain);
  if (found.length === 0) {
    say(
      `${mark.warn()} Wake isn't paired with ${bold(host)}. ${dim("wakectl status lists what is.")}`,
    );
    return;
  }
  for (const [key, app] of found) {
    const placeKey = await keychain.get(key);
    if (placeKey) {
      await spin(`Telling ${app.domain} to forget ${app.agent.name} on this machine`, async () => {
        try {
          await forgetPlace(app, placeKey);
        } catch (error) {
          // Already gone on the app's side is what forgetting wanted.
          if (!isUnpaired(error)) throw error;
        }
      });
      await keychain.delete(key);
    }
    const after = changeConfig((now) => {
      const { [key]: _gone, ...apps } = now.apps;
      if (Object.values(apps).some((one) => one.domain === app.domain)) return { ...now, apps };
      // The app is gone from here, and the consent to start runs by itself with it.
      const { [app.domain]: _consent, ...incidents } = now.incidents;
      return { ...now, apps, incidents };
    });
    await forgetUnlisted(config, after);
    say(`${mark.ok()} Forgot ${bold(app.agent.name)} on ${bold(app.domain)}`);
  }
}
