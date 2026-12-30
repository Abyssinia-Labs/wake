// Wake looks at a fix on staging itself (WAK-33): one GET or HEAD, on the
// path a check's yes names, at an address the machine's owner listed. It
// tells what came back and judges nothing: a status that is fine for one
// path is the failure on another. It counts for the fix only while staging
// says that it runs the fix's commit, before the requests and after them.
import { PROOF_NAME, type RequestProof, type RequestSide } from "../contract-prove";
import { soon } from "../proc-end";
import { type AccessToken, accessOf } from "./access";
import { type Answered, type Ask, ask } from "./ask-staging";
import { scrub, scrubLine } from "./scrub";
import { type StagingRequest, type StagingSetting, targetOf } from "./staging";
import { type Dial, openWay } from "./staging-proxy";
import { commitAt } from "./version-at";

/** On each version, so six are the most of a whole look: one address for the fix, and one without it. */
const TIMES = 3;
/** Of how its answer begins, in characters: enough to recognise a page or an error by. */
const MOST_SHOWN = 1_000;

export type LookOptions = {
  /** The repository's stagings, as the owner listed them. */
  settings: readonly StagingSetting[];
  /** Whether its owner still has this one listed: asked before every request. */
  listed: (setting: StagingSetting) => Promise<boolean>;
  /** The one the app says has the fix, when it says. */
  named?: string;
  base: string;
  commit: string;
  request: StagingRequest;
  left: () => number;
  signal?: AbortSignal;
  say: (line: string) => void;
  access?: (origin: string) => Promise<AccessToken | null>;
  dial?: Dial;
  ca?: string;
};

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

/** What a person could read in it; nothing for a picture and the like. */
function readable({ type, text }: Answered): string {
  if (text === null) return "";
  if (/^text\/html\b/.test(type)) {
    return text
      .replace(/<(script|style|svg)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, " ")
      .replace(/<!--[\s\S]*?(?:-->|$)|<[^>]*(?:>|$)/g, " ")
      .split("\n")
      .map((line) => line.trim().replace(/\s+/g, " "))
      .filter((line) => line !== "")
      .join("\n");
  }
  return /^(?:text\/|application\/(?:[\w.-]+\+)?(?:json|xml)\b)/.test(type) ? text : "";
}

/** What leaves this machine of an answer: Wake's own token is taken out first, in case the page repeats it. */
function shown(answered: Answered, access: AccessToken | undefined): string {
  let text = readable(answered);
  for (const one of access ? [access.secret, access.id] : []) {
    text = text.replaceAll(one, "[hidden]");
  }
  const all = scrub(text, [], Number.POSITIVE_INFINITY);
  return all.length > MOST_SHOWN ? `${all.slice(0, MOST_SHOWN - 1)}…` : all;
}

type At = { setting: StagingSetting; ask: Ask };
type Series = { side: RequestSide; cached: boolean } | { none: string };

/** The request at one address, three times, and its version once more. */
async function series({ setting, ask: at }: At, commit: string, once: Once): Promise<Series> {
  const first = await once(at);
  if ("none" in first) return first;
  let { cached } = first;
  for (let i = 1; i < TIMES; i++) {
    const again = await once(at);
    if ("none" in again) return again;
    if (again.status !== first.status) return { none: "it doesn't answer the same each time" };
    cached ||= again.cached;
  }
  // A deploy in the middle would have answered for another version.
  const now = await commitAt(setting, at);
  if ("none" in now || !commit.startsWith(now.commit)) {
    return { none: "it no longer says that it runs that version" };
  }
  const output = shown(first, at.access);
  return { side: { commit, status: first.status, ...(output ? { output } : {}) }, cached };
}
type Once = (at: Ask) => Promise<Answered | { none: string }>;

/** Which address runs the fix, and which still runs what broke: the first of each. */
async function found(
  o: LookOptions,
  proxy: string,
  refused: readonly string[],
): Promise<{
  fix?: At;
  old?: At;
}> {
  const at: { fix?: At; old?: At } = {};
  const named = o.named === undefined ? undefined : URL.parse(o.named)?.origin;
  for (const setting of o.settings) {
    const { origin } = setting;
    const access = setting.access
      ? await soon((o.access ?? accessOf)(origin), o.left(), null)
      : null;
    if (setting.access && !access) {
      o.say(`${origin}: its service token isn't on this machine any more; list it again`);
      continue;
    }
    const how: Ask = {
      origin,
      proxy,
      may: async () => inTime(o) && (await soon(o.listed(setting), o.left(), false)) && inTime(o),
      left: o.left,
      ...(access ? { access } : {}),
      ...(o.signal ? { signal: o.signal } : {}),
      ...(o.ca ? { ca: o.ca } : {}),
    };
    const before = refused.length;
    const said = await commitAt(setting, how);
    if ("none" in said) {
      o.say(`${origin} doesn't say which version it runs: ${refused[before] ?? said.none}`);
      continue;
    }
    const runs = [o.base, o.commit].filter((one) => one.startsWith(said.commit));
    if (runs.length !== 1) {
      o.say(`${origin} runs neither version, or doesn't say which: ${said.commit}`);
    } else if (runs[0] === o.base) at.old ??= { setting, ask: how };
    // The app said where the fix is: another place that has it too isn't what it asked about.
    else if (named === undefined || origin === named) at.fix ??= { setting, ask: how };
  }
  return at;
}

const inTime = (o: LookOptions): boolean => o.signal?.aborted !== true && o.left() > 0;

/** What staging answers with the fix, and without it where one still runs the version that broke; or why there is none. */
export async function look(o: LookOptions): Promise<{ proof: RequestProof } | { none: string }> {
  const named = o.named === undefined ? undefined : URL.parse(o.named)?.origin;
  if (o.named !== undefined && !o.settings.some((one) => one.origin === named)) {
    return { none: "the app's staging isn't one its owner listed here" };
  }
  const way = await openWay(new Set(o.settings.map((one) => targetOf(one.origin))), o.dial);
  try {
    const at = await found(o, way.proxy, way.refused);
    if (!inTime(o)) return { none: "there was no time left for it" };
    if (!at.fix) return { none: "no staging listed here says that it runs the fix" };
    let made = 0;
    const once: Once = async (one) => {
      made += 1;
      return await ask(o.request, one);
    };
    // The fix first: nothing about the old version may cost it.
    const after = await series(at.fix, o.commit, once);
    if ("none" in after) return { none: `${at.fix.setting.origin}: ${after.none}` };
    const before = at.old ? await series(at.old, o.base, once) : null;
    if (before && "none" in before) o.say(`${at.old?.setting.origin}: ${before.none}`);
    if (!inTime(o)) return { none: "there was no time left for it" };
    const old = before && "side" in before ? before : null;
    const { method, path } = o.request;
    const from = after.cached || old?.cached ? "; answered from a cache" : "";
    return {
      proof: {
        what: "request",
        name: scrubLine(`${method} ${path}`, [], PROOF_NAME),
        detail: `${made} requests, ${TIMES} on ${old ? "each version" : "the fix"}${from}`,
        ...(old ? { before: old.side } : {}),
        after: after.side,
      },
    };
  } finally {
    way.close();
  }
}
