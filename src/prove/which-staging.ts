// Which of the listed stagings runs a fix, and which still runs what broke,
// for whatever Wake looks at there: a request (request.ts) or a picture
// (picture.ts). Its owner's setting is asked again before anything goes out.
import { soon } from "../proc-end";
import { type AccessToken, accessOf } from "./access";
import type { Ask } from "./ask-staging";
import { type StagingSetting, targetOf } from "./staging";
import { type Dial, openWay } from "./staging-proxy";
import { commitAt } from "./version-at";

export type WhereOptions = {
  /** The repository's stagings, as the owner listed them. */
  settings: readonly StagingSetting[];
  /** Whether its owner still has this one listed: asked before every request. */
  listed: (setting: StagingSetting) => Promise<boolean>;
  /** The one the app says has the fix, when it says. */
  named?: string;
  base: string;
  commit: string;
  left: () => number;
  /** One end for all of it: whoever stopped it, or its time. */
  signal?: AbortSignal;
  say: (line: string) => void;
  /** Which of several that run the same it had best be, where that matters. */
  fits?: (setting: StagingSetting) => boolean;
  access?: (origin: string) => Promise<AccessToken | null>;
  dial?: Dial;
  ca?: string;
};

/** An address that runs what is asked for, and how to ask it. */
export type At = { setting: StagingSetting; ask: Ask };

/** What could be a commit in its answer, for the owner who has just listed it (commands/staging.ts). */
export async function commitNow(
  setting: StagingSetting,
  access: AccessToken | null,
  how: { dial?: Dial; ca?: string } = {},
): Promise<{ commit: string } | { none: string }> {
  const way = await openWay(new Set([targetOf(setting.origin)]), how.dial);
  try {
    const said = await commitAt(setting, {
      origin: setting.origin,
      proxy: way.proxy,
      may: async () => true,
      left: () => Number.POSITIVE_INFINITY,
      ...(access ? { access } : {}),
      ...(how.ca ? { ca: how.ca } : {}),
    });
    return "none" in said ? { none: way.refused.at(-1) ?? said.none } : said;
  } finally {
    way.close();
  }
}

/** Which of the two `said` is, or null: one that is the beginning of both says neither. */
function runsOf({ base, commit }: Pick<WhereOptions, "base" | "commit">, said: string) {
  const [one, ...more] = [base, commit].filter((it) => it.startsWith(said));
  return one === undefined || more.length > 0 ? null : one;
}

/** Whether it still says that it runs `commit`, by the rule it was found with. */
export async function stillRuns(o: WhereOptions, at: At, commit: string): Promise<boolean> {
  const now = await commitAt(at.setting, at.ask);
  return !("none" in now) && runsOf(o, now.commit) === commit;
}

/**
 * Which address runs the fix, and which still runs what broke: the first of
 * each that fits, or else the first. Every one is asked. `unsure` when one that could have the fix doesn't say what it runs:
 * without a `fix`, only a clear word from all of them means that none has it yet.
 */
export async function found(
  o: WhereOptions,
  proxy: string,
  refused: readonly string[],
): Promise<{
  fix?: At;
  old?: At;
  unsure: boolean;
}> {
  const at: { fix?: At; old?: At; unsure: boolean } = { unsure: false };
  const better = (had: At | undefined, now: At): At =>
    had && (o.fits?.(had.setting) !== false || o.fits(now.setting) === false) ? had : now;
  const named = o.named === undefined ? undefined : URL.parse(o.named)?.origin;
  for (const setting of o.settings) {
    const { origin } = setting;
    const asked = named === undefined || origin === named;
    const access = setting.access
      ? await soon((o.access ?? accessOf)(origin), o.left(), null, o.signal)
      : null;
    if (setting.access && !access) {
      o.say(`${origin}: its service token isn't on this machine any more; list it again`);
      at.unsure ||= asked;
      continue;
    }
    const how: Ask = {
      origin,
      proxy,
      may: async () =>
        inTime(o) && (await soon(o.listed(setting), o.left(), false, o.signal)) && inTime(o),
      left: o.left,
      ...(access ? { access } : {}),
      ...(o.signal ? { signal: o.signal } : {}),
      ...(o.ca ? { ca: o.ca } : {}),
    };
    const before = refused.length;
    const said = await commitAt(setting, how);
    if ("none" in said) {
      o.say(`${origin} doesn't say which version it runs: ${refused[before] ?? said.none}`);
      at.unsure ||= asked;
      continue;
    }
    const runs = runsOf(o, said.commit);
    if (runs === null) {
      o.say(`${origin} runs neither version, or doesn't say which: ${said.commit}`);
      // Another commit is a clear word, the beginning of both isn't.
      at.unsure ||= asked && o.commit.startsWith(said.commit);
    } else if (runs === o.base) at.old = better(at.old, { setting, ask: how });
    // The app said where the fix is: another place that has it too isn't what it asked about.
    else if (asked) at.fix = better(at.fix, { setting, ask: how });
  }
  return at;
}

export const inTime = (o: WhereOptions): boolean => o.signal?.aborted !== true && o.left() > 0;

/** The app's staging has to be one its owner listed; why it isn't, or null. */
export function unlisted(o: WhereOptions): string | null {
  const named = o.named === undefined ? undefined : URL.parse(o.named)?.origin;
  return o.named !== undefined && !o.settings.some((one) => one.origin === named)
    ? "the app's staging isn't one its owner listed here"
    : null;
}
