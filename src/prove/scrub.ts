// What a test printed, made fit to leave this machine: no terminal codes, no
// unseen characters, none of its folders or its names, and nothing that
// looks like a credential. The test had none of the listener's environment
// and couldn't read the home (sandbox.ts), so this is the second fence. It
// hides rather too much than too little, and before anything is cut, or half
// a secret would no longer look like one.
import { homedir, hostname, userInfo } from "node:os";
import { basename } from "node:path";
import { secretsIn } from "../finish/secrets";

/** With more secrets than this in it, none of it is anybody's to read. */
const MOST_SECRETS = 200;
const HIDDEN = "[hidden]";

const [ESC, BELL] = [String.fromCharCode(27), String.fromCharCode(7)];
/** Colours and the like, a link or a title up to its end, and the two-character ones. */
const CODES = new RegExp(
  [
    `${ESC}\\[[0-?]*[ -/]*[@-~]`,
    `${ESC}\\][^${ESC}${BELL}]{0,2000}(?:${BELL}|${ESC}\\\\)`,
    `${ESC}[@-Z\\\\-_]`,
  ].join("|"),
  "g",
);

const NAME =
  "(?:secret|token|passw(?:or)?d|passphrase|api[_-]?key|private[_-]?key|access[_-]?key|credential|authorization|cookie|session)";
/** Each with what it finds, in words for `hides`. */
const RULES: [RegExp, string, string][] = [
  [/-----BEGIN [A-Z0-9 ]{1,60}-----[\s\S]*?(?:-----END [A-Z0-9 ]{1,60}-----|$)/g, HIDDEN, "a key"],
  // Everything between a scheme and the last @ of the word: a sign-in in an address.
  [/([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/@"'<>]{1,512}@/gi, `$1${HIDDEN}@`, "a sign-in in an address"],
  [/\b(bearer|basic)\s+[A-Za-z0-9+/=_.~-]{8,}/gi, `$1 ${HIDDEN}`, "a token"],
  // A name that says so, and its value to the end of the quotes or of the line.
  [
    new RegExp(
      `(${NAME}[\\w-]{0,40}["'\`]?\\s{0,4}[:=]\\s{0,4})("[^"\\n]*"|'[^'\\n]*'|\`[^\`\\n]*\`|[^\\n]+)`,
      "gi",
    ),
    `$1${HIDDEN}`,
    "a value that is named as a secret",
  ],
  // Tokens known by their beginning.
  [
    /(?<![A-Za-z0-9])(?:gh[pousr]_|github_pat_|glpat-|xox[abeoprs]-|xapp-|AIza|[srp]k_(?:live|test)_|whsec_|sk-|npm_|AKIA|ASIA|AGE-SECRET-KEY-|gwk_|wk_)[A-Za-z0-9_-]{12,}/g,
    HIDDEN,
    "a token",
  ],
  [
    /(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/g,
    HIDDEN,
    "a signed token",
  ],
  // Long and in no word: a key in a shape nobody listed. A commit's 40 digits stay.
  [
    /(?<![A-Za-z0-9+/_-])(?=[A-Za-z0-9+/_-]*[A-Z])(?=[A-Za-z0-9+/_-]*[a-z])(?=[A-Za-z0-9+/_-]*\d)[A-Za-z0-9+_-]{32,}={0,2}(?![A-Za-z0-9])/g,
    HIDDEN,
    "a long random word",
  ],
];

/** The beginning and the end of `text`, at most `most` characters in all. */
export function ends(text: string, most: number): string {
  if (text.length <= most) return text;
  const gap = "\n…\n";
  const head = Math.floor((most - gap.length) / 3);
  return `${text.slice(0, head)}${gap}${text.slice(-(most - gap.length - head))}`;
}

/** `text` for a pattern that means it as it stands. */
const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Accounts and machines many have: they tell nobody apart, and are words of their own ("no test runner"). */
const ANYBODY = /^(?:admin|build|ci|dev|docker|localhost|node|root|runner|test|ubuntu|user)$/i;

/** `text` with each name replaced where it is a whole word. A short one is in too much to take out. */
export function withoutNames(text: string, names: readonly (readonly [string, string])[]): string {
  let out = text;
  for (const [name, by] of names) {
    if (name.length <= 3 || ANYBODY.test(name)) continue;
    out = out.replace(
      new RegExp(`(?<![\\p{L}\\p{N}])${literal(name)}(?![\\p{L}\\p{N}])`, "gu"),
      by,
    );
  }
  return out;
}

const NAMES = (): [string, string][] => [
  [hostname(), "this-machine"],
  [basename(userInfo().homedir), "user"],
  [userInfo().username, "user"],
];

/** `text` without `path`, in whatever case it is written: a Mac's disk takes them all for the same. */
const withoutPath = (text: string, path: string, by: string): string =>
  text.replace(new RegExp(literal(path), "gi"), by);

/**
 * `text` for the app, at most `most` characters; each of `folders` becomes
 * nothing, the home `~`. All of it is read before any of it is cut, however
 * long: each rule goes through it once, and spawn.ts keeps it bounded.
 */
export function scrub(text: string, folders: readonly string[], most: number): string {
  let out = text.replaceAll("\r\n", "\n").replace(CODES, "");
  out = out.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) => (c === "\n" || c === "\t" ? c : ""));
  for (const folder of [...folders].sort((a, b) => b.length - a.length)) {
    if (folder.length > 1) out = withoutPath(withoutPath(out, `${folder}/`, ""), folder, ".");
  }
  for (const [rule, by] of RULES) out = out.replace(rule, by);
  // And the shapes a run's commit is refused for.
  const secrets = new Set(secretsIn(out).map((one) => one.value));
  if (secrets.size > MOST_SECRETS) return HIDDEN;
  for (const value of secrets) out = out.replaceAll(value, HIDDEN);
  for (const home of [homedir(), userInfo().homedir]) {
    if (home.length > 3) out = withoutPath(out, home, "~");
  }
  out = withoutNames(out, NAMES());
  return ends(out.replace(/\n{3,}/g, "\n\n").trim(), most);
}

/** The same for something that is one line: a name, a path or a reason. */
export function scrubLine(text: string, folders: readonly string[], most: number): string {
  // Whole, so that the cut below is the only one.
  const line = scrub(text, folders, Number.POSITIVE_INFINITY).replace(/\s+/g, " ");
  return line.length > most ? `${line.slice(0, Math.max(0, most - 1))}…` : line;
}

/** What kind of thing `scrub` would take out of `text`, for where nothing can be: a picture. Null for none. */
export function hides(text: string): string | null {
  const rule = RULES.find(([one]) => text.search(one) >= 0);
  if (rule) return rule[2];
  const [secret] = secretsIn(text);
  if (secret) return secret.kind;
  if (
    [homedir(), userInfo().homedir].some(
      (home) => home.length > 3 && withoutPath(text, home, "") !== text,
    )
  ) {
    return "this machine's home folder";
  }
  return withoutNames(text, NAMES()) === text ? null : "a name of this machine's or its account's";
}
