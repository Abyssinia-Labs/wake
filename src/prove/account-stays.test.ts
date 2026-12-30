// Where a test account must never show up while a whole check signs in with it
// (sign-in.ts), in this machine's own Chrome: what the agent is told, what
// lies in Wake's folder, what the app gets, the log, the errors, and the
// arguments and environment of every program that Wake starts.
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { nextIncidents } from "../commands/incidents";
import { withStaging } from "../commands/staging";
import { withSignIn } from "../commands/staging-sign-in";
import { defaults } from "../config";
import { checkRules } from "../incident-rules";
import { check, fixed, live, newHome, paths, REPO, setUp, start, tearDown } from "../test-incident";
import { findChrome } from "./chrome";
import type { LookWork } from "./look-for-check";
import { lookAtPage } from "./picture";
import { account, setting, signIn, signIns } from "./test-sign-in";
import { chromeFlags } from "./test-staging";

const program = await findChrome();
const OLD = "https://old.staging.example";
const { staging, look } = await signIns({}, ({ path, host }) =>
  path.startsWith("/version?") ? new Response(host.startsWith("old.") ? live : fixed) : null,
);

beforeAll(setUp);
afterAll(tearDown);

const DOMAIN = "app.example";
const repos = { [DOMAIN]: [REPO] };
const allowed = [setting.origin, OLD].reduce(
  (config, origin) => {
    const one = withStaging(config, DOMAIN, { ...setting, origin });
    return withSignIn(one, { domain: DOMAIN, repo: REPO, origin }, signIn).config;
  },
  nextIncidents({ ...defaults(), repos }, "allow", DOMAIN, REPO),
);

/** Every way in which either could be written there. */
function hidden(...its: string[]): string[] {
  return its.flatMap((one) => [
    one,
    encodeURIComponent(one),
    new URLSearchParams({ a: one }).toString().slice(2),
    Buffer.from(one).toString("base64").replace(/=+$/, ""),
    JSON.stringify(one).slice(1, -1),
  ]);
}

/** One whole check that asks for `path`: its pictures, and in `heard` all that could have heard of the account. */
async function whole(
  path: string,
  kept = account,
): Promise<{ heard: Record<string, string>; pictures: Uint8Array[] }> {
  // A commit gets two checks on a machine, and no more.
  newHome();
  const pictures: Uint8Array[] = [];
  const heard: Record<string, string[]> = { agent: [], app: [], log: [], programs: [], home: [] };
  const tell = (who: string, what: unknown): void =>
    void heard[who]?.push(typeof what === "string" ? what : (JSON.stringify(what) ?? ""));
  const spawn = Bun.spawn;
  const started = spyOn(Bun, "spawn").mockImplementation(((...args: Parameters<typeof spawn>) => {
    // Without an environment of its own a program gets this one's.
    const options: { env?: unknown } = Array.isArray(args[0]) ? (args[1] ?? {}) : args[0];
    tell("programs", [args[0], options.env ?? process.env]);
    return spawn(...args);
  }) as typeof spawn);
  const written = spyOn(process.stdout, "write").mockImplementation((line) => {
    tell("log", String(line));
    return true;
  });
  const picture: LookWork["picture"] = async (o) =>
    await lookAtPage({
      ...o,
      ...{ dial: staging.dial, ca: staging.ca, chrome: { flags: chromeFlags(staging.ca) } },
      // The keychain's place alone: what was refused is written down as always.
      ...(o.accounts ? { accounts: { ...o.accounts, get: async () => kept } } : {}),
    });
  try {
    const outcome = await start(
      check(fixed),
      "codex",
      async (run) => {
        tell("agent", run);
        if (run.check) tell("agent", checkRules(run, run.check));
        return {
          ok: true,
          said: JSON.stringify({
            commit: fixed,
            verdict: "yes",
            reason: "Orders are there again.",
            test: { file: "live.test.ts", name: "saves twice" },
            request: null,
            picture: { path, signedIn: true },
          }),
        };
      },
      {
        config: { staging: allowed.staging },
        deps: { look: { request: async () => ({ none: "" }), picture } },
        options: {
          onEvent: (line) => tell("log", line),
          picture: async (jpeg) => {
            // What it shows is in its pixels, where no text can be looked for.
            pictures.push(jpeg);
            return `id-${pictures.length}`;
          },
          prove: async (proof) => {
            tell("app", proof);
            return { taken: true };
          },
        },
      },
    );
    tell("app", outcome);
  } finally {
    started.mockRestore();
    written.mockRestore();
  }
  for (const one of await readdir(paths.home, { recursive: true, withFileTypes: true })) {
    if (one.isFile()) tell("home", await Bun.file(join(one.parentPath, one.name)).text());
  }
  return {
    heard: Object.fromEntries(Object.entries(heard).map(([who, all]) => [who, all.join("\n")])),
    pictures,
  };
}

describe.skipIf(program === null)("a test account", () => {
  test("shows up nowhere in a check that signs in with it, and with one that is refused", async () => {
    const wrong = { ...account, password: "not the right one &+" };
    const all = [await whole("/orders"), await whole("/secret"), await whole("/orders", wrong)];
    const [fits, shown, refused] = all.map((one) => one.heard);
    // It did sign in, each time: with the fix, and without it.
    expect(fits?.app).toContain('"detail":"1280 by 800, signed in as a test account');
    expect(fits?.app).toContain('"before":{"commit"');
    expect(shown?.app).toContain("the page shows the account's password");
    expect(refused?.app).toContain("couldn't sign in: signing in didn't work");
    expect(refused?.home).toContain("staging-account app.example acme/widgets");
    expect(fits?.agent).toContain("signs in with a test account first");
    expect(fits?.programs).toContain("--user-data-dir=");
    const secrets = hidden(account.name, account.password, wrong.password);
    const found = all.flatMap(({ heard }, n) =>
      Object.entries(heard).flatMap(([who, what]) =>
        secrets.filter((one) => what.includes(one)).map((one) => `${n} ${who}: ${one}`),
      ),
    );
    expect(found).toEqual([]);
    // Its pictures are, pixel for pixel, those of a page that never had the account on it.
    const [blank, other] = await Promise.all(
      ["/blank", "/moves"].map((path) => look(path, undefined, {}, { base: live, commit: fixed })),
    );
    if (!blank || !other || "none" in blank || "none" in other)
      throw new Error("there is nothing to compare with");
    expect(all[0]?.pictures).toHaveLength(2);
    for (const one of all[0]?.pictures ?? []) {
      expect(Buffer.from(one).equals(blank.seen.after.jpeg)).toBe(true);
      expect(Buffer.from(one).equals(other.seen.after.jpeg)).toBe(false);
    }
    expect([all[1]?.pictures, all[2]?.pictures]).toEqual([[], []]);
  }, 240_000);
});
