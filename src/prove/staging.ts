// Where Wake may look at a fix on staging itself (`wakectl staging`). The
// machine's owner lists each address, one repository at a time: the app and
// the agent can pick a path on one of them, and never add another.

/**
 * `repo` runs at `origin`, which answers the commit it runs at `commitAt`;
 * `access` when it wants a service token. `pictures` when Wake may also open
 * its pages and photograph them, which then may load from `also` as well, and
 * `signIn` how it may sign in first, with an account kept elsewhere (accounts.ts).
 */
export type StagingSetting = {
  repo: string;
  origin: string;
  commitAt: string;
  access?: true;
  pictures?: true;
  also?: string[];
  signIn?: SignIn;
};
/** On the page `at`, and in once a page shows the text `shows`, which none shows before. */
export type SignIn = { at: string; shows: string };
export const MOST_ALSO = 20;

/** What a check asks for: read-only, and a path alone. */
export const METHODS = ["GET", "HEAD"] as const;
export type StagingRequest = { method: (typeof METHODS)[number]; path: string };

/** Short enough that `HEAD <path>` is a proof's name as it stands. */
const MAX_PATH = 190;

/** An address as `https://staging.example.com`: no path, no sign-in, nothing after it. */
export function isOrigin(v: unknown): v is string {
  if (typeof v !== "string" || v.length > 200) return false;
  const url = URL.parse(v);
  return url?.protocol === "https:" && url.hostname !== "" && url.origin === v;
}

/**
 * A path on an address, spelled the way it is sent: `//elsewhere`, `/a/../b`,
 * a fragment or a space would be read as something else than what it says.
 */
export function isStagingPath(v: unknown): v is string {
  if (typeof v !== "string" || v.length > MAX_PATH || !/^\/(?!\/)[!-~]*$/.test(v)) return false;
  if (v.includes("\\")) return false;
  const url = URL.parse(v, "https://staging.invalid");
  return url?.origin === "https://staging.invalid" && `${url.pathname}${url.search}` === v;
}

/** What follows the `#` when it is a route of the page's script, `#/orders`, so another page; else it is a place on it. */
export const isRoute = (hash: string): boolean => /^#[/!]/.test(hash);

/** A few words as a page shows them, such as "Sign out". */
export const isShownText = (v: unknown): v is string =>
  typeof v === "string" && /^[^\s\p{C}](?:[^\p{C}]{0,58}[^\s\p{C}])$/u.test(v);

function signInOf(v: unknown): SignIn | null {
  if (typeof v !== "object" || v === null) return null;
  const { at, shows } = v as Record<string, unknown>;
  return isStagingPath(at) && isShownText(shows) ? { at, shows } : null;
}

export function isStagingRequest(v: unknown): v is StagingRequest {
  if (typeof v !== "object" || v === null) return false;
  const { method, path } = v as Record<string, unknown>;
  return METHODS.some((one) => one === method) && isStagingPath(path);
}

/** The lists as the config file has them; an entry that can't be read is left out. */
export function readStaging(
  v: unknown,
  keyOf: (domain: string) => string,
  isRepo: (v: unknown) => v is string,
): Record<string, StagingSetting[]> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
  const out: Record<string, StagingSetting[]> = {};
  for (const [domain, list] of Object.entries(v)) {
    const listed: unknown[] = Array.isArray(list) ? list : [];
    const settings = listed.flatMap((one): StagingSetting[] => {
      if (typeof one !== "object" || one === null) return [];
      const { repo, origin, commitAt, access, pictures, also, signIn } = one as Record<
        string,
        unknown
      >;
      const signs = pictures === true ? signInOf(signIn) : null;
      return isRepo(repo) && isOrigin(origin) && isStagingPath(commitAt)
        ? [
            {
              repo: repo.toLowerCase(),
              origin,
              commitAt,
              ...(access === true ? { access: true as const } : {}),
              ...(pictures === true ? { pictures: true as const } : {}),
              ...(pictures === true && Array.isArray(also) && also.length > 0
                ? { also: also.filter(isOrigin).slice(0, MOST_ALSO) }
                : {}),
              ...(signs ? { signIn: signs } : {}),
            },
          ]
        : [];
    });
    if (settings.length > 0) out[keyOf(domain)] = settings;
  }
  return out;
}

/** Those of `repo`, for one app. */
export const stagingFor = (settings: readonly StagingSetting[], repo: string): StagingSetting[] =>
  settings.filter((one) => one.repo === repo.toLowerCase());

/** `host:port`, as a connection to it is asked for. */
export function targetOf(origin: string): string {
  const { hostname, port } = new URL(origin);
  return `${hostname}:${port || "443"}`;
}
