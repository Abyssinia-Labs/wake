// The accounts Wake signs in with on a staging: whose each is, when it goes,
// and when one that was refused is left alone.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { nextIncidents } from "../commands/incidents";
import { stagingLines, withoutStaging, withStaging } from "../commands/staging";
import { keepSignIn, withSignIn } from "../commands/staging-sign-in";
import { type Config, changeConfig, defaults, loadConfig } from "../config";
import type { KeyStore } from "../secrets";
import { newHome, paths, REPO, setUp, tearDown } from "../test-incident";
import { forgetUnlisted, keepAccess } from "./access";
import {
  accountOf,
  forgetRefused,
  isAccount,
  keepAccount,
  noteRefused,
  wasRefused,
} from "./accounts";
import type { StagingSetting } from "./staging";

beforeAll(setUp);
afterAll(tearDown);
beforeEach(newHome);

const DOMAIN = "app.example";
const OTHER_APP = "other.example";
const OTHER_REPO = "acme/gears";
const one: StagingSetting = {
  repo: REPO,
  origin: "https://staging.example",
  commitAt: "/version",
  pictures: true,
};
const { origin } = one;
const whose = { domain: DOMAIN, repo: REPO, origin };
const signIn = { at: "/login?review=1", shows: "Sign out" };
const ada = { name: "ada@app.example", password: " with a space at both ends " };
const alan = { name: "alan@app.example", password: "another one's words" };

/** Both apps and both repositories, on the same staging. */
const listed = [DOMAIN, OTHER_APP].reduce((config: Config, domain) => {
  const repos = { ...config.repos, [domain]: [REPO, OTHER_REPO] };
  return [REPO, OTHER_REPO].reduce(
    (now, repo) => withStaging(nextIncidents(now, "allow", domain, repo), domain, { ...one, repo }),
    { ...config, repos },
  );
}, defaults());
const every = [DOMAIN, OTHER_APP].flatMap((domain) =>
  [REPO, OTHER_REPO].map((repo) => ({ domain, repo, origin })),
);
const signed = every.reduce((now, its) => withSignIn(now, its, signIn).config, listed);

function keys(): { kept: Map<string, string>; store: KeyStore } {
  const kept = new Map<string, string>();
  return {
    kept,
    store: {
      get: async (name) => kept.get(name) ?? null,
      set: async (name, value) => void kept.set(name, value),
      delete: async (name) => void kept.delete(name),
    },
  };
}

test("each app and repository has its own, on the same staging too", async () => {
  const { kept, store } = keys();
  await keepAccount(whose, ada, store);
  for (const other of every.slice(1)) {
    expect(await accountOf(other, store)).toBeNull();
    await keepAccount(other, alan, store);
  }
  expect(kept.size).toBe(4);
  expect(await accountOf({ ...whose, repo: "Acme/Widgets" }, store)).toEqual(ada);
  // Taken off for one of them, by whichever command, the others keep theirs.
  await forgetUnlisted(signed, withoutStaging(signed, DOMAIN, REPO), store);
  expect(await accountOf(whose, store)).toBeNull();
  expect(kept.size).toBe(3);
  await forgetUnlisted(signed, withoutStaging(signed, OTHER_APP, OTHER_REPO), store);
  expect(kept.size).toBe(2);
});

test("is for an address with pictures, and goes when that is listed again without it", async () => {
  const plain = { ...one, origin: "https://a.example", pictures: undefined };
  const { pictures: _none, ...bare } = plain;
  const config = withStaging(listed, DOMAIN, bare);
  expect(() => withSignIn(config, { ...whose, origin: bare.origin }, signIn)).toThrow("--pictures");
  expect(stagingLines(signed).join("\n")).toContain(
    'signed in at /login?review=1, once a page shows "Sign out"',
  );
  const { kept, store } = keys();
  await keepAccount(whose, ada, store);
  await keepAccess(origin, { id: "id-of-a-token", secret: "secret-of-it" }, store);
  await forgetUnlisted(signed, signed, store);
  expect(kept.size).toBe(2);
  await forgetUnlisted(signed, withStaging(signed, DOMAIN, one), store);
  expect(await accountOf(whose, store)).toBeNull();
  // What else is kept for the address stays.
  expect(kept.size).toBe(1);
  for (const bad of ["", "short", "two\nlines of it"]) {
    expect(isAccount({ ...ada, password: bad })).toBe(false);
  }
});

test("a refused one is left alone for an hour, or until its owner gives it anew", () => {
  const { home } = paths;
  const at = 1_800_000_000_000;
  const hour = 60 * 60_000;
  expect(wasRefused(home, whose, at)).toBe(false);
  noteRefused(home, whose, at);
  expect(wasRefused(home, whose, at + hour - 1)).toBe(true);
  expect(wasRefused(home, whose, at + hour)).toBe(false);
  for (const other of every.slice(1)) expect(wasRefused(home, other, at)).toBe(false);
  forgetRefused(home, whose);
  expect(wasRefused(home, whose, at)).toBe(false);
});

test("the list of them says nothing about an account, and one that can't be read says so", async () => {
  noteRefused(paths.home, whose);
  const file = join(paths.home, "refused-sign-ins.json");
  expect(Object.keys(await Bun.file(file).json())).toEqual([
    `staging-account ${DOMAIN} ${REPO} ${origin}`,
  ]);
  await Bun.write(file, "no JSON");
  expect(() => wasRefused(paths.home, whose)).toThrow();
});

const works = async (): Promise<null> => null;
test("giving one keeps it with the config, or leaves both as they were", async () => {
  const was = process.env.WAKE_HOME;
  process.env.WAKE_HOME = join(paths.home, "own");
  const { store } = keys();
  try {
    changeConfig(() => listed);
    noteRefused(process.env.WAKE_HOME, whose);
    await keepSignIn(whose, ada, signIn, works, store);
    expect(await accountOf(whose, store)).toEqual(ada);
    expect(wasRefused(process.env.WAKE_HOME, whose)).toBe(false);
    const its = (await loadConfig()).staging[DOMAIN]?.find((it) => it.repo === REPO);
    expect(its).toEqual({ ...one, signIn });
    expect(JSON.stringify(await loadConfig())).not.toContain(ada.name);
    // One that is refused changes nothing: not the account, the page, or the wait.
    noteRefused(process.env.WAKE_HOME, whose);
    const no = async (): Promise<string> => "the form is still there";
    const other = { at: "/elsewhere", shows: "Bye" };
    await expect(keepSignIn(whose, alan, other, no, store)).rejects.toThrow("nothing has changed");
    expect(await accountOf(whose, store)).toEqual(ada);
    expect((await loadConfig()).staging[DOMAIN]).toContainEqual({ ...one, signIn });
    expect(wasRefused(process.env.WAKE_HOME, whose)).toBe(true);
    // Taken off the list while it was tried: the account from before is back.
    changeConfig((now) => withoutStaging(now, DOMAIN, REPO));
    await expect(keepSignIn(whose, alan, signIn, works, store)).rejects.toThrow("--pictures");
    expect(await accountOf(whose, store)).toEqual(ada);
    const nowhere = { ...whose, repo: "acme/nowhere" };
    await expect(keepSignIn(nowhere, alan, signIn, works, store)).rejects.toThrow("--pictures");
    expect(await accountOf(nowhere, store)).toBeNull();
  } finally {
    if (was === undefined) delete process.env.WAKE_HOME;
    else process.env.WAKE_HOME = was;
  }
});

test("what is typed unseen arrives as it was typed, but for the line's end", async () => {
  const script = `import { hiddenLines } from ${JSON.stringify(join(import.meta.dir, "..", "prompt.ts"))};
    process.stdout.write(JSON.stringify(await hiddenLines(["a", "b", "c"])));`;
  const proc = Bun.spawn([process.execPath, "-e", script], {
    stdin: new Blob([`ada@app.example\r\n${ada.password}\n`]),
    stdout: "pipe",
  });
  expect(await new Response(proc.stdout).json()).toEqual(["ada@app.example", ada.password, ""]);
});
