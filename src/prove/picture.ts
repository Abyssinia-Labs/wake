// What a person sees of a fix on staging (WAK-33): Wake opens the page a
// check's yes names, as a visitor nobody knows, and photographs it, with the
// fix and where one still runs what broke, without it. As with a request
// (request.ts), it judges nothing, and it counts only while staging says
// which version it runs, before the picture and after it.
import { soon } from "../proc-end";
import { findChrome, startChrome } from "./chrome";
import { HIGH, photograph, WIDE } from "./page";
import { targetOf } from "./staging";
import { type Dial, openWay } from "./staging-proxy";
import { commitAt } from "./version-at";
import { type At, found, inTime, unlisted, type WhereOptions } from "./which-staging";

export type PictureSide = { commit: string; jpeg: Uint8Array };
export type Pictures = { detail: string; before?: PictureSide; after: PictureSide };
export type PictureOptions = WhereOptions & {
  path: string;
  /** What a test needs of Chrome beside Wake's own, and which it is. */
  chrome?: { program?: string; flags: readonly string[] };
};

const CLOSE_MS = 10_000;
/** Named in the log, for the owner to list; a page can ask for any number. */
const MOST_HOSTS = 8;

/** What a page asked for and didn't get, so that its owner knows what to list. */
function sayRefused(o: PictureOptions, at: At, asked: Set<string>, refused: readonly string[]) {
  const all = [...asked].filter((one) => refused.some((why) => why.startsWith(`${one} `)));
  if (all.length === 0) return;
  const more = all.length > MOST_HOSTS ? ` and ${all.length - MOST_HOSTS} more` : "";
  const some = all.slice(0, MOST_HOSTS).map((one) => `https://${one.replace(/:443$/, "")}`);
  o.say(
    `${at.setting.origin}: the page asked for ${some.join(", ")}${more}, which isn't listed (--also)`,
  );
}

async function pictureOf(
  o: PictureOptions,
  at: At,
  commit: string,
  program: string,
  dial: Dial | undefined,
): Promise<PictureSide | { none: string }> {
  const { origin, also = [] } = at.setting;
  // A Chrome and a way of its own for each address: what one may reach is no word for the other.
  const way = await openWay(new Set([origin, ...also].map(targetOf)), dial, { browser: true });
  const chrome = await startChrome(program, {
    proxy: way.proxy,
    ...(o.chrome ? { flags: o.chrome.flags } : {}),
  });
  const asked = new Set<string>();
  try {
    const shot = await soon(
      photograph(chrome, {
        origin,
        path: o.path,
        proxy: way.proxy,
        may: at.ask.may,
        left: o.left,
        asked: (url) => asked.add(targetOf(url)),
        ...(at.ask.access ? { access: at.ask.access } : {}),
      }),
      o.left(),
      { none: "there was no time left for it" },
    );
    if ("none" in shot) return shot;
    const now = await commitAt(at.setting, at.ask);
    if ("none" in now || !commit.startsWith(now.commit)) {
      return { none: "it no longer says that it runs that version" };
    }
    return { commit, jpeg: shot.jpeg };
  } catch {
    // Its words can hold the page's, and one side's trouble is none of the other's.
    return { none: "Chrome stopped, or couldn't open it" };
  } finally {
    sayRefused(o, at, asked, way.refused);
    await soon(chrome.close(), CLOSE_MS, undefined);
    way.close();
  }
}

export async function lookAtPage(
  o: PictureOptions,
): Promise<{ seen: Pictures } | { none: string }> {
  const not = unlisted(o);
  if (not) return { none: not };
  const program = o.chrome?.program ?? (await findChrome());
  if (program === null) return { none: "there is no Chrome on this machine to open it with" };
  const way = await openWay(new Set(o.settings.map((one) => targetOf(one.origin))), o.dial);
  try {
    const at = await found(o, way.proxy, way.refused);
    if (!inTime(o)) return { none: "there was no time left for it" };
    if (!at.fix) return { none: "no staging listed here says that it runs the fix" };
    const after = await pictureOf(o, at.fix, o.commit, program, o.dial);
    if ("none" in after) return { none: `${at.fix.setting.origin}: ${after.none}` };
    const old = at.old ? await pictureOf(o, at.old, o.base, program, o.dial) : null;
    if (old && "none" in old) o.say(`${at.old?.setting.origin}: ${old.none}`);
    if (!inTime(o)) return { none: "there was no time left for it" };
    return {
      seen: {
        detail: `${WIDE} by ${HIGH}, signed in as nobody`,
        ...(old && "jpeg" in old ? { before: old } : {}),
        after,
      },
    };
  } finally {
    way.close();
  }
}
