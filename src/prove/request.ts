// Wake looks at a fix on staging itself (WAK-33): one GET or HEAD, on the
// path a check's yes names, at an address the machine's owner listed. It
// tells what came back and judges nothing: a status that is fine for one
// path is the failure on another. It counts for the fix only while staging
// says that it runs the fix's commit, before the requests and after them.
import type { RequestProof, RequestSide } from "../contract-prove";
import { PROOF_NAME } from "../contract-prove";
import { type AccessToken, accessOf } from "./access";
import { type Answered, type Ask, ask } from "./ask-staging";
import { scrub, scrubLine } from "./scrub";
import { type StagingRequest, type StagingSetting, targetOf } from "./staging";
import { type Dial, openWay } from "./staging-proxy";

const TIMES = 3;
/** Of how its answer begins, in characters: enough to recognise a page or an error by. */
const MOST_SHOWN = 1_000;
/** An answer to "which commit" is short. A long page can hold any commit's name. */
const MOST_SAID = 4_096;

export type LookOptions = {
  /** The repository's stagings, as the owner listed them. */
  settings: readonly StagingSetting[];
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

/** What in `said` could be a commit's name, whole or its beginning. */
const namesIn = (said: string): string[] =>
  said.match(/(?<![A-Za-z0-9])[0-9a-f]{7,64}(?![A-Za-z0-9])/g) ?? [];

/** Which of `commits` an address says it runs, and null when that isn't clear. */
export function runs(said: string, commits: readonly string[]): string | null {
  const named = namesIn(said);
  const meant = commits.filter((one) => named.some((token) => one.startsWith(token)));
  return meant.length === 1 ? (meant[0] ?? null) : null;
}

/** What the address answers about the commit it runs. */
async function saidAt(
  setting: StagingSetting,
  o: Ask,
): Promise<{ text: string } | { none: string }> {
  const said = await ask({ method: "GET", path: setting.commitAt }, o);
  if ("none" in said) return said;
  if (said.status !== 200) return { none: `it answers ${said.status} there` };
  return said.text.length > MOST_SAID ? { none: "that is a whole page" } : { text: said.text };
}

async function commitAt(
  setting: StagingSetting,
  o: Ask,
  commits: readonly string[],
): Promise<string | null> {
  const said = await saidAt(setting, o);
  return "none" in said ? null : runs(said.text, commits);
}

/** What could be a commit in its answer, for the owner who has just listed it (commands/staging.ts). */
export async function commitsAt(
  setting: StagingSetting,
  access: AccessToken | null,
  how: { dial?: Dial; ca?: string } = {},
): Promise<{ commits: string[] } | { none: string }> {
  const way = await openWay(new Set([targetOf(setting.origin)]), how.dial);
  try {
    const said = await saidAt(setting, {
      origin: setting.origin,
      proxy: way.proxy,
      left: () => Number.POSITIVE_INFINITY,
      ...(access ? { access } : {}),
      ...(how.ca ? { ca: how.ca } : {}),
    });
    if ("none" in said) return { none: way.refused.at(-1) ?? said.none };
    // Numbers alone are a date or a count far more often than a commit.
    const commits = [...new Set(namesIn(said.text).filter((one) => /[a-f]/.test(one)))].slice(0, 3);
    return commits.length > 0 ? { commits } : { none: "there is no commit in its answer" };
  } finally {
    way.close();
  }
}

/** What a person could read in it; nothing for a picture and the like. */
function readable({ type, text }: Answered): string {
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

async function sideOf(
  setting: StagingSetting,
  commit: string,
  at: Ask,
  o: LookOptions,
): Promise<RequestSide | { none: string }> {
  const first = await ask(o.request, at);
  if ("none" in first) return first;
  for (let i = 1; i < TIMES; i++) {
    const again = await ask(o.request, at);
    if ("none" in again) return again;
    if (again.status !== first.status) return { none: "it doesn't answer the same each time" };
  }
  // A deploy in the middle would have answered for another version.
  if ((await commitAt(setting, at, [o.base, o.commit])) !== commit) {
    return { none: "it changed its version meanwhile" };
  }
  const output = shown(first, at.access);
  return { commit, status: first.status, ...(output ? { output } : {}) };
}

/** What staging answers with the fix, and without it where one still runs the version that broke; or why there is none. */
export async function look(o: LookOptions): Promise<{ proof: RequestProof } | { none: string }> {
  const named = o.named === undefined ? undefined : URL.parse(o.named)?.origin;
  if (named !== undefined && !o.settings.some((one) => one.origin === named)) {
    return { none: "the app's staging isn't one its owner listed here" };
  }
  const over = (): boolean => o.signal?.aborted === true || o.left() <= 0;
  const way = await openWay(new Set(o.settings.map((one) => targetOf(one.origin))), o.dial);
  let before: RequestSide | undefined;
  let after: RequestSide | undefined;
  let why = "no staging listed here says that it runs the fix";
  try {
    for (const setting of o.settings) {
      if (over()) return { none: "there was no time left for it" };
      const { origin } = setting;
      const access = setting.access ? await (o.access ?? accessOf)(origin) : null;
      if (setting.access && !access) {
        o.say(`${origin}: its service token isn't on this machine any more; list it again`);
        continue;
      }
      const at: Ask = {
        origin,
        proxy: way.proxy,
        left: o.left,
        ...(access ? { access } : {}),
        ...(o.signal ? { signal: o.signal } : {}),
        ...(o.ca ? { ca: o.ca } : {}),
      };
      const refused = way.refused.length;
      const commit = await commitAt(setting, at, [o.base, o.commit]);
      const fixed = commit === o.commit;
      if (commit === null) {
        const told = way.refused[refused];
        o.say(`${origin} doesn't say that it runs either version${told ? `: ${told}` : ""}`);
      }
      // The app said where the fix is: another place that has it too isn't what it asked about.
      if (commit === null || (fixed ? after || (named && origin !== named) : before)) continue;
      const side = await sideOf(setting, commit, at, o);
      if ("none" in side) {
        o.say(`${origin}: ${side.none}`);
        if (fixed) why = side.none;
      } else if (fixed) after = side;
      else before = side;
    }
  } finally {
    way.close();
  }
  if (over()) return { none: "there was no time left for it" };
  if (!after) return { none: why };
  const { method, path } = o.request;
  return {
    proof: {
      what: "request",
      name: scrubLine(`${method} ${path}`, [], PROOF_NAME),
      detail: `asked ${TIMES} times on ${before ? "each version" : "the fix alone"}`,
      ...(before ? { before } : {}),
      after,
    },
  };
}
