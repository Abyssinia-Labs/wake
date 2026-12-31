#!/usr/bin/env -S bun --config=/dev/null --no-env-file
// wakectl: pair Wake with an app, run the listener, and look after it.
// Bun is told to load no bunfig.toml and no .env from where it starts: a
// run's agent starts Wake's run tools from its worktree, outside its
// sandbox, and the branch could ship either to run code there (the PR 68
// review). The compiled binary is built with the same two switched off.
import { parseArgs } from "node:util";
import pkg from "../package.json";
import { check } from "./commands/check";
import { doctor, setup } from "./commands/doctor";
import { hook } from "./commands/hook";
import { incidents } from "./commands/incidents";
import { JSON_COMMANDS, printJson, takesJson } from "./commands/json";
import { limits } from "./commands/limits";
import { merges } from "./commands/merges";
import { model } from "./commands/model";
import { open } from "./commands/open";
import { forget, pair } from "./commands/pair";
import { proofs } from "./commands/proofs";
import { prune } from "./commands/prune";
import { read } from "./commands/read";
import { repos } from "./commands/repos";
import { roots } from "./commands/roots";
import { fetch, gh, push } from "./commands/run-tools";
import { install, logs, pause, resume, uninstall } from "./commands/service";
import { allow, mode, permissions, trust } from "./commands/settings";
import { staging } from "./commands/staging";
import { status } from "./commands/status";
import { stop } from "./commands/stop";
import { update } from "./commands/update";
import { COMMANDS, help } from "./help";
import { listen } from "./listener";
import { messageOf, say, warn } from "./log";
import { bold, closest, mark } from "./ui";

class Usage extends Error {
  constructor(usage: string) {
    super(`usage: wakectl ${usage}`);
    this.name = "Usage";
  }
}

async function main(argv: string[]): Promise<void> {
  // gh's own flags (--json, --title) are its, not wakectl's: run-tools.ts reads them.
  if (argv[0] === "gh") return gh(argv.slice(1));
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      follow: { type: "boolean", short: "f", default: false },
      remove: { type: "boolean", default: false },
      tool: { type: "string" },
      app: { type: "string" },
      effort: { type: "string" },
      test: { type: "string" },
      in: { type: "string" },
      url: { type: "string" },
      "commit-at": { type: "string" },
      access: { type: "boolean", default: false },
      pictures: { type: "boolean", default: false },
      also: { type: "string", multiple: true },
      at: { type: "string" },
      shows: { type: "string" },
      updates: { type: "boolean", default: false },
      check: { type: "string", multiple: true },
      days: { type: "string", default: "7" },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
    },
  });
  const [command, ...rest] = positionals;
  if (values.version) return say(pkg.version);
  if (values.help || !command || command === "help") return say(help());
  if (values.json) {
    // Only the forms that change nothing: `repos allow x --json` would change the config.
    if (!takesJson(command) || rest.length > 0) {
      throw new Usage(`${JSON_COMMANDS.join("|")} --json`);
    }
    return printJson(command);
  }

  switch (command) {
    case "setup":
      return setup();
    case "doctor":
      return doctor();
    case "check": {
      const [domain] = rest;
      if (!domain) throw new Usage("check <domain>");
      return check(domain);
    }
    case "pair": {
      const [domain, code] = rest;
      if (!domain || !code) throw new Usage("pair <domain> <code> [--tool claude|codex|cursor]");
      return pair(domain, code, values.tool);
    }
    case "forget": {
      const [domain] = rest;
      if (!domain) throw new Usage("forget <domain>");
      return forget(domain);
    }
    case "install":
      return install();
    case "update":
      return update();
    case "uninstall":
      return uninstall();
    case "status":
      return status();
    case "logs":
      return logs(values.follow);
    case "read":
      return read(rest[0]);
    case "hook":
      return hook(rest[0]);
    case "push":
      return push();
    case "fetch":
      return fetch();
    case "stop": {
      const [name] = rest;
      if (!name) throw new Usage("stop <name>");
      return stop(name);
    }
    case "open":
      return open(rest[0]);
    case "pause":
      return pause();
    case "resume":
      return resume();
    case "mode":
      return mode(rest[0]);
    case "permissions":
      return permissions(rest[0]);
    case "model":
      return model(rest[0], rest[1], values.effort);
    case "allow":
      return allow(rest[0], values.remove);
    case "repos":
      return repos(rest[0], rest[1], values.app);
    case "incidents":
      return incidents(rest[0], rest[1], values.app);
    case "proofs":
      return proofs(rest[0], rest[1], values);
    case "merges":
      return merges(rest[0], rest[1], values);
    case "staging":
      return staging(rest[0], rest[1], { ...values, commitAt: values["commit-at"] });
    case "roots":
      return roots(rest[0], rest[1]);
    case "limits":
      return limits(rest[0], rest[1]);
    case "trust":
      return trust(rest[0], rest[1]);
    case "prune": {
      const days = Number(values.days);
      if (!Number.isFinite(days) || days < 0) throw new Usage("prune [--days <n>]");
      return prune(days);
    }
    case "listen":
      return listen();
    default: {
      const near = closest(command, COMMANDS);
      throw new Usage(
        `<command>; "${command}" is not one.${near ? ` Did you mean ${bold(near)}?` : ""} See wakectl help.`,
      );
    }
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  warn(`${mark.fail()} ${messageOf(error)}`);
  process.exit(error instanceof Usage ? 2 : 1);
});
