// Wake looks at a fix on staging itself (WAK-33): one GET or HEAD, on the
// path a check's yes names, at an address the machine's owner listed. It
// tells what came back and judges nothing: a status that is fine for one
// path is the failure on another. It counts for the fix only while staging
// says that it runs the fix's commit, before the requests and after them.
import { PROOF_NAME, type RequestProof, type RequestSide } from "../contract-prove";
import type { AccessToken } from "./access";
import { type Answered, type Ask, ask } from "./ask-staging";
import { scrub, scrubLine } from "./scrub";
import { type StagingRequest, targetOf } from "./staging";
import { openWay } from "./staging-proxy";
import { commitAt } from "./version-at";
import { type At, found, inTime, unlisted, type WhereOptions } from "./which-staging";

/** On each version, so six are the most of a whole look: one address for the fix, and one without it. */
const TIMES = 3;
/** Of how its answer begins, in characters: enough to recognise a page or an error by. */
const MOST_SHOWN = 1_000;

export type LookOptions = WhereOptions & { request: StagingRequest };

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

/** What staging answers with the fix, and without it where one still runs the version that broke; or why there is none. */
export async function look(o: LookOptions): Promise<{ proof: RequestProof } | { none: string }> {
  const not = unlisted(o);
  if (not) return { none: not };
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
