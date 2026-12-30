// Which commit a staging runs, by its own word at the path its owner gave.
// A look counts for a fix only while this is the fix's, so whatever isn't
// clear is "not known": an answer from a cache, a long page, none, or two.
import { type Ask, ask } from "./ask-staging";
import type { StagingSetting } from "./staging";

/** An answer to "which commit" is short. A long page can hold any commit's name. */
const MOST_SAID = 4_096;
/** A word that could be a commit's, whole or its beginning, and the stamp a build puts after it. */
const COMMIT = /(?<![A-Za-z0-9])([0-9a-f]{7,64})(?:[-_.+]\d{6,})?(?![A-Za-z0-9])/g;

/** The one commit `said` names, or why there isn't one. */
export function commitIn(said: string): { commit: string } | { none: string } {
  const named = [...said.toLowerCase().matchAll(COMMIT)].flatMap(([, one]) => (one ? [one] : []));
  const [longest] = named.sort((a, b) => b.length - a.length);
  if (longest === undefined) return { none: "there is no commit in its answer" };
  // The same one short and whole is still one.
  return named.every((one) => longest.startsWith(one))
    ? { commit: longest }
    : { none: "there is more than one thing in its answer that could be a commit" };
}

/** What the address says that it runs now. */
export async function commitAt(
  setting: StagingSetting,
  o: Ask,
): Promise<{ commit: string } | { none: string }> {
  // A query of its own, which no cache on the way has an answer to.
  const mark = `${setting.commitAt.includes("?") ? "&" : "?"}wake=${crypto.randomUUID()}`;
  const path = `${setting.commitAt}${mark}`;
  const said = await ask({ method: "GET", path }, { ...o, fresh: true });
  if ("none" in said) return said;
  if (said.status !== 200) return { none: `it answers ${said.status} there` };
  if (said.cached) return { none: "its answer comes from a cache" };
  if (said.text === null) return { none: "its answer isn't text" };
  return said.text.length > MOST_SAID
    ? { none: "its answer is a whole page" }
    : commitIn(said.text);
}
