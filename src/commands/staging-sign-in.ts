// `wakectl staging sign-in <owner/name> --url <https://…> --at </login>`: the
// account Wake may sign in with on a staging it photographs (prove/sign-in.ts).
// Asked for unshown, tried at once, and kept where the place keys are.
import { type Config, changeConfig, loadConfig } from "../config";
import { say } from "../log";
import { hiddenLines } from "../prompt";
import { type Account, accessOf, isAccount, keepAccount } from "../prove/access";
import { signInNow } from "../prove/picture";
import { isStagingPath, type StagingSetting } from "../prove/staging";
import { bold, dim, mark } from "../ui";

export const SIGN_IN_FORM = "wakectl staging sign-in <owner/name> --url <https://…> --at </login>";

/** The config with `at` as the sign-in page of an address that is listed for pictures. */
export function withSignIn(
  config: Config,
  domain: string,
  repo: string,
  origin: string,
  at: string,
): { config: Config; one: StagingSetting } {
  const list = config.staging[domain] ?? [];
  const listed = list.find((one) => one.repo === repo && one.origin === origin);
  if (!listed?.pictures) {
    throw new Error(
      `Let Wake take pictures there first: wakectl staging allow ${repo} --url ${origin} --commit-at <path> --pictures`,
    );
  }
  const one: StagingSetting = { ...listed, signIn: at };
  const staging = { ...config.staging, [domain]: list.map((it) => (it === listed ? one : it)) };
  return { config: { ...config, staging }, one };
}

async function askAccount(origin: string): Promise<Account> {
  say(
    `${mark.warn()} Use an account made for this alone, on staging only, with nothing real in it and few rights.\n` +
      dim(
        `  Pictures of what it sees at ${origin} go to the app. Wake blanks its e-mail and never shows its password,\n` +
          "  but can't read what is drawn in an image or a canvas.",
      ),
  );
  const [name = "", password = ""] = await hiddenLines([
    "The account's e-mail or name",
    "Its password",
  ]);
  const account = { name, password };
  if (!isAccount(account)) {
    throw new Error("That isn't an account Wake can use: a name of 3 characters, a password of 6.");
  }
  return account;
}

export async function stagingSignIn(
  domain: string,
  repo: string,
  origin: string | undefined,
  at: string | undefined,
): Promise<void> {
  if (origin === undefined || at === undefined) throw new Error(`usage: ${SIGN_IN_FORM}`);
  if (!isStagingPath(at)) throw new Error(`${at} isn't a path on ${origin}, such as /login.`);
  // Refused before anyone types a secret for it.
  const { one } = withSignIn(await loadConfig(), domain, repo, origin, at);
  const account = await askAccount(origin);
  await keepAccount(origin, account);
  changeConfig((now) => withSignIn(now, domain, repo, origin, at).config);
  say(
    `${mark.ok()} A check may now ask for a page of ${bold(origin)} that needs a sign-in\n${dim(
      `  To take it back: wakectl staging allow ${repo} … again, without the account, or staging remove.`,
    )}`,
  );
  const not = await signInNow(one, account, one.access ? await accessOf(origin) : null);
  say(
    not === null
      ? `${mark.ok()} Wake signed in there just now`
      : `${mark.warn()} Wake couldn't sign in there, so it would send no such picture: ${not}`,
  );
}
