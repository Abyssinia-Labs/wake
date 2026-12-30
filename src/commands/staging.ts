// `wakectl staging [allow|remove <owner/name>] --url <https://…> --commit-at <path>`:
// where Wake may look at a fix on staging itself (prove/request.ts). Off
// until this machine's owner says so, on top of `wakectl incidents allow`;
// the address is theirs to say, never the app's or the agent's.
import { type Config, changeConfig, incidentsAllowed, loadConfig } from "../config";
import { isRepo } from "../contract";
import { say } from "../log";
import { hiddenLines } from "../prompt";
import {
  type AccessToken,
  accessOf,
  forgetUnlisted,
  isAccessToken,
  keepAccess,
} from "../prove/access";
import { findChrome } from "../prove/chrome";

import { isOrigin, isStagingPath, MOST_ALSO, type StagingSetting } from "../prove/staging";
import { commitNow } from "../prove/which-staging";
import { bold, cyan, dim, mark } from "../ui";
import { domainOf, incidentsLine } from "./repos";
import { SIGN_IN_FORM, stagingSignIn } from "./staging-sign-in";

const FORM = "--url https://staging.example.com --commit-at /api/version";
const USAGE = `usage: wakectl staging [allow|remove <owner/name>] ${FORM} [--access] [--pictures [--also <https://…>]…] [--app <domain>]\n       ${SIGN_IN_FORM} [--app <domain>]`;

/** An address, and all that its owner allowed there. */
function about(one: StagingSetting): string {
  const all = [`${one.origin}, its commit at ${one.commitAt}`];
  if (one.access) all.push("with a service token");
  if (one.pictures) all.push("and pictures of its pages");
  for (const other of one.also ?? []) all.push(`which load from ${other}`);
  if (one.signIn) {
    all.push(`signed in at ${one.signIn.at}, once a page shows "${one.signIn.shows}"`);
  }
  return all.join(", ");
}

export function stagingLines(config: Config): string[] {
  const entries = Object.entries(config.staging);
  if (entries.length === 0) {
    return [
      `Wake looks at no staging itself. ${dim("To let it, one address at a time:")} ${cyan(`wakectl staging allow <owner/name> ${FORM}`)}`,
    ];
  }
  return entries.flatMap(([domain, list]) => [
    bold(domain),
    ...list.map((one) => `  ${mark.ok()} ${one.repo} ${dim(about(one))}`),
  ]);
}

/** The config after `one` is listed, replacing what was said of its address before. */
export function withStaging(config: Config, domain: string, one: StagingSetting): Config {
  if (!incidentsAllowed(config, domain, one.repo)) {
    throw new Error(`Let its incidents start runs here first: ${incidentsLine(domain, one.repo)}`);
  }
  const others = (config.staging[domain] ?? []).filter(
    (old) => old.repo !== one.repo || old.origin !== one.origin,
  );
  return { ...config, staging: { ...config.staging, [domain]: [...others, one] } };
}

/** The config with one address of a repository taken off, or all of them. */
export function withoutStaging(
  config: Config,
  domain: string,
  repo: string,
  origin?: string,
): Config {
  const rest = (config.staging[domain] ?? []).filter(
    (one) => one.repo !== repo || (origin !== undefined && one.origin !== origin),
  );
  const staging = { ...config.staging, [domain]: rest };
  if (rest.length === 0) delete staging[domain];
  return { ...config, staging };
}

/** As a person types an address: a slash at its end, or capitals in its name, are no other one. */
function originOf(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  const read = URL.parse(url);
  if (!read || !isOrigin(read.origin) || read.href !== `${read.origin}/`) {
    throw new Error(
      `${url} isn't an address alone, such as https://staging.example.com: https, and no path.`,
    );
  }
  return read.origin;
}

async function askToken(): Promise<AccessToken> {
  const [id = "", secret = ""] = await hiddenLines([
    "Service token: Client ID",
    "Service token: Client Secret",
  ]);
  const token = { id: id.trim(), secret: secret.trim() };
  if (!isAccessToken(token)) throw new Error("That isn't a service token: an ID and a secret.");
  return token;
}

export async function staging(
  action: string | undefined,
  repo: string | undefined,
  o: {
    app?: string | undefined;
    url?: string | undefined;
    commitAt?: string | undefined;
    access?: boolean | undefined;
    pictures?: boolean | undefined;
    also?: string[] | undefined;
    at?: string | undefined;
    shows?: string | undefined;
  },
): Promise<void> {
  const config = await loadConfig();
  if (action === undefined) return say(stagingLines(config).join("\n"));
  if (!["allow", "remove", "sign-in"].includes(action) || !repo) throw new Error(USAGE);
  if (!isRepo(repo)) throw new Error(`${repo} isn't owner/name, as on GitHub.`);
  const domain = domainOf(config, o.app);
  const name = repo.toLowerCase();
  const origin = originOf(o.url);
  if (action === "sign-in") return await stagingSignIn({ domain, repo: name, origin }, o);
  if (action === "remove") {
    const after = changeConfig((now) => withoutStaging(now, domain, name, origin));
    await forgetUnlisted(config, after);
    return say(
      `${mark.ok()} Wake no longer looks at ${bold(origin ?? "any staging")} for ${bold(name)} and ${bold(domain)}`,
    );
  }
  const { commitAt } = o;
  if (origin === undefined || commitAt === undefined) throw new Error(USAGE);
  if (!isStagingPath(commitAt)) {
    throw new Error(`${commitAt} isn't a path on ${origin}, such as /api/version.`);
  }
  const also = [...new Set((o.also ?? []).flatMap((url) => originOf(url) ?? []))].filter(
    (it) => it !== origin,
  );
  if (also.length > 0 && !o.pictures) throw new Error("--also goes with --pictures.");
  if (also.length > MOST_ALSO) throw new Error(`At most ${MOST_ALSO} other addresses.`);
  const one: StagingSetting = {
    repo: name,
    origin,
    commitAt,
    ...(o.access ? { access: true as const } : {}),
    ...(o.pictures ? { pictures: true as const } : {}),
    ...(also.length > 0 ? { also } : {}),
  };
  // Refused before anyone types a secret for it.
  withStaging(config, domain, one);
  if (o.access) await keepAccess(origin, await askToken());
  const after = changeConfig((now) => withStaging(now, domain, one));
  await forgetUnlisted(config, after);
  say(
    `${mark.ok()} When a check says yes to a fix in ${bold(name)}, Wake looks at ${bold(origin)} itself`,
  );
  say(
    dim(
      "  One GET or HEAD the check names, only while that address says it runs the fix: three times,\n" +
        "  and three more where another listed address still runs the broken version, six at most.\n" +
        `  ${bold(domain)} gets the status and up to 1,000 characters of what came back.`,
    ),
  );
  if (o.pictures) {
    say(
      dim(
        "  And a picture of one page the check names, opened in this machine's Chrome, signed in as nobody.\n" +
          "  Its requests may only read: anything but GET and HEAD is refused. That is no word about WebSockets:\n" +
          "  one to a listed address stays open, and over it a page can change what a visitor may change on staging.\n" +
          "  With a test account (staging sign-in), a page can change what this test account may change on staging.\n" +
          "  What is typed into a field is emptied first; checkboxes, sliders and choices stay as they are.\n" +
          "  A page that shows anything Wake would hide isn't photographed.\n" +
          "  Wake can't read what is drawn in an image or a canvas: list only a staging the app's people may see.",
      ),
    );
    if ((await findChrome()) === null) say(`${mark.warn()} There is no Chrome on this machine yet`);
  }
  const token = o.access ? await accessOf(origin) : null;
  const said = await commitNow(one, token);
  say(
    "none" in said
      ? `${mark.warn()} Wake can't tell which commit it runs, so it would send nothing: ${said.none}`
      : `${mark.ok()} It says that it runs ${said.commit} now`,
  );
}
