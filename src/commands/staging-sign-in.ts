// `wakectl staging sign-in <owner/name> --url <https://…> --at </login> --shows <text>`:
// the account Wake may sign in with on a staging it photographs (prove/sign-in.ts).
// Asked for unshown and tried at once. Only one that opens it is kept, where
// the place keys are: a refused one changes nothing that was there.
import { type Config, changeConfig, loadConfig, paths } from "../config";
import { say } from "../log";
import { hiddenLines } from "../prompt";
import { accessOf } from "../prove/access";
import {
  type Account,
  accountOf,
  forgetAccount,
  forgetRefused,
  isAccount,
  keepAccount,
  type Whose,
} from "../prove/accounts";
import { signInNow } from "../prove/picture";
import { isShownText, isStagingPath, type SignIn, type StagingSetting } from "../prove/staging";
import type { KeyStore } from "../secrets";
import { bold, dim, mark } from "../ui";

export const SIGN_IN_FORM =
  'wakectl staging sign-in <owner/name> --url <https://…> --at </login> --shows "Sign out"';

/** The config with how to sign in at an address that is listed for pictures. */
export function withSignIn(
  config: Config,
  { domain, repo, origin }: Whose,
  signIn: SignIn,
): { config: Config; one: StagingSetting } {
  const list = config.staging[domain] ?? [];
  const listed = list.find((one) => one.repo === repo && one.origin === origin);
  if (!listed?.pictures) {
    throw new Error(
      `Let Wake take pictures there first: wakectl staging allow ${repo} --url ${origin} --commit-at <path> --pictures`,
    );
  }
  const one: StagingSetting = { ...listed, signIn };
  const staging = { ...config.staging, [domain]: list.map((it) => (it === listed ? one : it)) };
  return { config: { ...config, staging }, one };
}

async function askAccount(origin: string): Promise<Account> {
  say(
    `${mark.warn()} Use an account made for this alone, on staging only, with nothing real in it and few rights.\n` +
      dim(
        `  Pictures of what it sees at ${origin} go to the app. Wake blanks its e-mail and never shows its password,\n` +
          "  but can't read what is drawn in an image or a canvas. A page can change what this test account may\n" +
          "  change on staging: Wake holds back its requests, but not what goes over a WebSocket.",
      ),
  );
  const [name = "", password = ""] = await hiddenLines([
    "The account's e-mail or name",
    "Its password",
  ]);
  const account = { name: name.trim(), password };
  if (!isAccount(account)) {
    throw new Error("That isn't an account Wake can use: a name of 3 characters, a password of 6.");
  }
  return account;
}

/** Keeps the account once `tried` says that it works, and says so in the config: both or neither. */
export async function keepSignIn(
  whose: Whose,
  account: Account,
  signIn: SignIn,
  tried: () => Promise<string | null>,
  store?: KeyStore,
): Promise<void> {
  const not = await tried();
  if (not !== null) {
    throw new Error(
      `Wake couldn't sign in there, so nothing is kept and nothing has changed: ${not}`,
    );
  }
  const before = await accountOf(whose, store);
  await keepAccount(whose, account, store);
  try {
    changeConfig((now) => withSignIn(now, whose, signIn).config);
  } catch (error) {
    // Taken off the list while it was tried, for one.
    await (before ? keepAccount(whose, before, store) : forgetAccount(whose, store));
    throw error;
  }
  forgetRefused(paths().home, whose);
}

export async function stagingSignIn(
  { origin, ...its }: Omit<Whose, "origin"> & { origin: string | undefined },
  { at, shows }: { at?: string | undefined; shows?: string | undefined },
): Promise<void> {
  if (origin === undefined || at === undefined || shows === undefined) {
    throw new Error(
      `usage: ${SIGN_IN_FORM}\n--shows is a short text on the page you get to by signing in, which the sign-in page doesn't have.`,
    );
  }
  const whose = { ...its, origin };
  if (!isStagingPath(at)) throw new Error(`${at} isn't a path on ${origin}, such as /login.`);
  if (!isShownText(shows)) {
    throw new Error('--shows is one line of 2 to 60 characters, such as "Sign out".');
  }
  const signIn = { at, shows };
  // Refused before anyone types a secret for it.
  const { one } = withSignIn(await loadConfig(), whose, signIn);
  const account = await askAccount(origin);
  // The form itself would show it, once it is filled in.
  if (account.name.toLowerCase().includes(shows.toLowerCase())) {
    throw new Error("--shows can't be part of the account's own name: choose another text.");
  }
  const token = one.access ? await accessOf(origin) : null;
  await keepSignIn(whose, account, signIn, () => signInNow(one, { ...account, ...signIn }, token));
  say(
    `${mark.ok()} Wake signed in there just now, and a check may ask for a page of ${bold(origin)} that needs it\n${dim(
      `  To take it back: wakectl staging allow ${whose.repo} … again, without the account, or staging remove.`,
    )}`,
  );
}
