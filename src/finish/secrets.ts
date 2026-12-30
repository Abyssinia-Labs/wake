// What looks like a secret in a run's changes. Wake refuses the change
// rather than push it, so each shape here is one a person would call a
// secret on sight: a known token format, a private key, a password in a
// URL, or a random-looking value under a name such as API_KEY. It is a
// net, not a proof: a secret in no known shape gets through, and the pull
// request is still read by a person.

export type Found = { kind: string; value: string };

// Not `\b`: in `my_ghp_…` the token still starts after the underscore.
const SHAPES: [string, RegExp][] = [
  ["a private key", /-----BEGIN (?:[A-Z0-9]{1,20} ){0,3}PRIVATE KEY(?: BLOCK)?-----[^-]{0,80}/g],
  ["an age key", /AGE-SECRET-KEY-1[0-9A-Z]{50,60}/g],
  ["an AWS key", /(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  [
    "a GitHub token",
    /(?<![A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{50,255})/g,
  ],
  ["a GitLab token", /(?<![A-Za-z0-9])glpat-[A-Za-z0-9_-]{20,}/g],
  [
    "a Slack token",
    /(?<![A-Za-z0-9])xox[abeoprs]-[A-Za-z0-9-]{20,}|(?<![A-Za-z0-9])xapp-[A-Za-z0-9-]{20,}/g,
  ],
  ["a Slack webhook", /hooks\.slack\.com\/services\/[A-Za-z0-9/]{30,}/g],
  ["a Google key", /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{35}/g],
  ["a Stripe key", /(?<![A-Za-z0-9])(?:[sr]k_live_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9+/=]{24,})/g],
  ["an AI provider's key", /(?<![A-Za-z0-9])sk-(?:ant-|proj-|or-)?[A-Za-z0-9_-]{32,}/g],
  ["an npm token", /(?<![A-Za-z0-9])npm_[A-Za-z0-9]{36}\b/g],
  ["an npm sign-in", /_authToken\s*=\s*["']?[A-Za-z0-9_-]{16,}/g],
  [
    "a signed token",
    /(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{10,200}\.eyJ[A-Za-z0-9_-]{10,4000}\.[A-Za-z0-9_-]{20,}/g,
  ],
];

const NAME =
  "(?:secret|token|passwd|password|passphrase|api[_-]?key|private[_-]?key|access[_-]?key|credential)";
/** `apiKey: "…"` in code or JSON, and `API_KEY=…` as an env file has it. */
const NAMED = [
  new RegExp(`${NAME}[A-Za-z0-9_]{0,40}["']?\\s{0,4}[:=]\\s{0,4}["'\`]([^\\s"'\`]{20,200})`, "gi"),
  new RegExp(`^(?:export )?[A-Z0-9_]{0,60}${NAME}[A-Z0-9_]{0,40}=([^\\s"'\`]{20,200})`, "gim"),
];
const IN_URL =
  /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@"'<>]{1,64}:([^\s/@"'<>]{8,128})@([^\s/"':<>]{1,253})/gi;

const PLACEHOLDER =
  /example|sample|placeholder|dummy|fake|test|changeme|change-me|your|xxxx|redacted|password|\*\*\*|\$\{|\$\(|\{\{|<|123456/i;

/** Bits per character: words and repeats are low, random text is high. */
function entropy(text: string): number {
  const counts = new Map<string, number>();
  for (const c of text) counts.set(c, (counts.get(c) ?? 0) + 1);
  let bits = 0;
  for (const n of counts.values()) bits -= (n / text.length) * Math.log2(n / text.length);
  return bits;
}

function looksRandom(value: string): boolean {
  return (
    /\d/.test(value) &&
    /[A-Za-z]/.test(value) &&
    entropy(value) >= 3.5 &&
    !PLACEHOLDER.test(value) &&
    // `config.apiKey2.value` is code that names a secret, not the secret.
    !/^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$()]*)+$/.test(value) &&
    !/^(?:https?:\/\/|\.{0,2}\/)/.test(value)
  );
}

/** Every secret-looking value in `text`, which may be a binary file's bytes read as latin1. */
export function secretsIn(text: string): Found[] {
  // UTF-16 is every other byte a NUL.
  const flat = text.includes("\0") ? text.replaceAll("\0", "") : text;
  const found: Found[] = [];
  for (const [kind, shape] of SHAPES) {
    for (const [value] of flat.matchAll(shape)) {
      // `ghp_xxxxxxxx…` and AWS's own documentation key are nobody's.
      const plainly = new Set(value).size < 8 || /EXAMPLE/.test(value);
      if (!plainly) found.push({ kind, value });
    }
  }
  for (const shape of NAMED) {
    for (const [, value] of flat.matchAll(shape)) {
      if (value && looksRandom(value)) found.push({ kind: "a key or password", value });
    }
  }
  for (const [, password, host] of flat.matchAll(IN_URL)) {
    if (!password || !host || PLACEHOLDER.test(password)) continue;
    if (/^(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(host) || /example/i.test(host)) continue;
    found.push({ kind: "a password in a URL", value: password });
  }
  return found;
}

const SECRET_FILE = [
  /^\.env(?:\..+)?$/,
  /\.(?:pem|key|p12|pfx|jks|keystore|p8|ppk|kdbx)$/,
  /^id_(?:rsa|dsa|ecdsa|ed25519)$/,
  /^\.(?:netrc|pypirc|git-credentials|pgpass|htpasswd)$/,
  /^credentials(?:\.json)?$/,
];

/** Whether a file of this name is one people keep secrets in. */
export function isSecretFile(path: string): boolean {
  const name = (path.split("/").at(-1) ?? "").toLowerCase();
  if (/\.(?:example|sample|template|dist)$/.test(name)) return false;
  return SECRET_FILE.some((one) => one.test(name));
}

/** A line for the log or the app, unless it would repeat a secret it is about. */
export function withheld(line: string): string {
  return secretsIn(line).length > 0 ? "(left out: it has what looks like a secret in it)" : line;
}
