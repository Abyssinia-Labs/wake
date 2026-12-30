// What a check's answer becomes by what Wake saw on staging: a yes that named
// a page nobody could look at is none, and nothing else there changes it.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { attemptsMade } from "../attempts";
import { nextIncidents } from "../commands/incidents";
import { withStaging } from "../commands/staging";
import { defaults } from "../config";
import type { AnyProof } from "../contract-prove";
import { attemptKey } from "../incidents";
import { app, check, fixed, newHome, paths, REPO, setUp, start, tearDown } from "../test-incident";
import type { LookWork } from "./look-for-check";

beforeAll(setUp);
afterAll(tearDown);

const DOMAIN = "app.example";
const ORIGIN = "https://staging.example";
const NOT_ALLOWED = "No page was looked at: pictures aren't allowed on that staging address.";
const plain = { repo: REPO, origin: ORIGIN, commitAt: "/version" };
const repos = { [DOMAIN]: [REPO] };
const incidents = nextIncidents({ ...defaults(), repos }, "allow", DOMAIN, REPO);
const requests = withStaging(incidents, DOMAIN, plain);
const pictures = withStaging(incidents, DOMAIN, { ...plain, pictures: true });
const seen: LookWork["picture"] = async ({ commit }) => ({
  seen: { detail: "1280 by 800", after: { commit, jpeg: new Uint8Array([0xff, 0xd8]) } },
});

/** The check that was asked for, and how many of the commit's two are used up afterwards. */
async function ends(o: {
  staging?: string;
  minutes?: number;
  verdict?: string;
  picture?: LookWork["picture"];
  config?: typeof pictures;
  request?: boolean;
  path?: string;
  takes?: boolean;
}) {
  // A commit gets two checks on a machine, and no more.
  newHome();
  const sent: AnyProof[] = [];
  const said: string[] = [];
  let looked = 0;
  let told = false;
  const { staging } = o.config ?? pictures;
  const outcome = await start(
    check(fixed, o.staging ? { staging: o.staging, tools: ["replay"] } : {}),
    "codex",
    async (run) => {
      told = run.check?.pictures === true;
      return {
        ok: true,
        said: JSON.stringify({
          commit: fixed,
          verdict: o.verdict ?? "yes",
          reason: "Saving works again.",
          test: { file: "live.test.ts", name: "saves twice" },
          request: o.request ? { method: "GET", path: "/a" } : null,
          picture: { path: o.path ?? "/orders", signedIn: false },
        }),
      };
    },
    {
      config: { staging, ...(o.minutes ? { incidentTimeoutMinutes: o.minutes } : {}) },
      deps: {
        look: {
          request: async () => ({ none: "staging answered nothing" }),
          picture: async (its) => {
            looked += 1;
            return await (o.picture ?? seen)(its);
          },
        },
      },
      options: {
        onEvent: (line) => said.push(line),
        picture: async () => (o.takes === false ? null : "id-1"),
        prove: async (proof) => {
          sent.push(proof);
          return { taken: true };
        },
      },
    },
  );
  const used = attemptsMade(paths.attempts, attemptKey(app("codex"), check(fixed)));
  return { ...outcome, looked, told, used, sent, said: said.join("\n") };
}

test("a page that Wake couldn't see takes the yes with it, and the app hears why", async () => {
  const why = "couldn't sign in: signing in didn't work: the form is still there";
  const told = await ends({ picture: async () => ({ none: `${ORIGIN}: ${why}` }) });
  // Which address it was stays in this machine's log.
  expect(told).toMatchObject({
    outcome: "failed",
    reason: `No answer: the check named a page on staging, and Wake couldn't see it: ${why}. The page is /orders.`,
    sent: [],
  });
  expect(told.said).toContain(`no picture from staging: ${ORIGIN}: ${why}`);
  // The commit's two checks are for checks: this one ended because of staging.
  expect(told.used).toBe(0);
  // One that has no time left itself is a check all the same.
  const late = await ends({ minutes: 1 });
  expect(late).toMatchObject({ outcome: "failed", looked: 0, used: 1 });
  expect(late.reason).toContain("there was no time left for it");
});

test("a fix that no staging has yet leaves the yes, and the app hears that nobody looked", async () => {
  const none = "no staging listed here runs the fix yet";
  const told = await ends({ picture: async () => ({ none, unlooked: "not yet" }) });
  expect(told).toMatchObject({ outcome: "done", used: 1, sent: [] });
  expect(told.reason).toBe(
    `yes ${fixed} evidence=none: Not looked at on staging: it doesn't run this fix yet. The test is live.test.ts > saves twice. Saving works again.`,
  );
  expect(told.said).toContain(`no picture from staging: ${none}`);
  // Seen, or a no: there is nothing of the kind to say.
  for (const other of [await ends({}), await ends({ verdict: "no" })]) {
    expect(other.reason).not.toContain("Not looked at");
  }
});

test("the checker is told of pages only where Wake could open the one it means", async () => {
  expect(await ends({ staging: ORIGIN })).toMatchObject({ told: true, looked: 1 });
  // A preview that its owner never listed: it names a page all the same, and the app hears of that.
  const preview = await ends({ staging: "https://pr-7.preview.example" });
  expect(preview).toMatchObject({ told: false, outcome: "done", looked: 0 });
  expect(preview.reason).toContain(NOT_ALLOWED);
});

test("a page nobody can make out is never left out of a yes", async () => {
  const garbled = await ends({ path: "https://staging.example/orders" });
  expect(garbled).toMatchObject({ outcome: "failed", looked: 0, sent: [] });
  expect(garbled.reason).toContain("not as a path that Wake can open");
  // That is the check's own doing, not staging's.
  expect(garbled.used).toBe(1);
  expect(await ends({ path: "/orders#summary" })).toMatchObject({ outcome: "done", looked: 1 });
  // A no needs none, and where no page is looked at, the app hears that of any.
  const no = await ends({ verdict: "no", path: "orders" });
  expect(no).toMatchObject({ outcome: "done", looked: 0 });
  expect(no.reason).not.toContain(NOT_ALLOWED);
  const none = await ends({ config: requests, path: "orders" });
  expect(none).toMatchObject({ outcome: "done", looked: 0 });
  expect(none.reason).toContain(NOT_ALLOWED);
});

test("so does an error on the way, in no words but Wake's own", async () => {
  const broken = await ends({
    picture: async () => {
      throw new Error("the words of a page");
    },
  });
  expect(broken).toMatchObject({ outcome: "failed" });
  expect(broken.reason).toContain("Wake hit an error on this machine");
  expect(broken.reason).not.toContain("the words of a page");
});

test("a page that was seen leaves the answer, whatever becomes of its picture", async () => {
  const taken = await ends({});
  expect([taken.outcome, taken.sent.length]).toEqual(["done", 1]);
  expect(taken.reason).toStartWith(`yes ${fixed} evidence=none: `);
  const refused = await ends({ takes: false });
  expect([refused.outcome, refused.sent.length]).toEqual(["done", 0]);
  expect(refused.said).toContain("the app takes none, or couldn't be reached");
});

test("so does a request that shows nothing, a no, and a page nobody was to look at", async () => {
  const request = await ends({ request: true });
  expect(request.outcome).toBe("done");
  expect(request.said).toContain("nothing from staging: staging answered nothing");
  const no = await ends({ verdict: "no" });
  expect(no).toMatchObject({ outcome: "done", looked: 0 });
  // Its owner lets Wake take no pictures, so the checker wasn't told of any.
  for (const config of [requests, incidents]) {
    const told = await ends({ config });
    expect(told).toMatchObject({ outcome: "done", looked: 0, told: false });
    expect(told.reason).toStartWith(`yes ${fixed} evidence=none: ${NOT_ALLOWED}`);
  }
  // One address allows them, and the fix is on another that doesn't.
  const other = await ends({
    picture: async () => ({ none: `${ORIGIN}: couldn't look`, unlooked: "not allowed" }),
  });
  expect(other).toMatchObject({ outcome: "done", looked: 1, used: 1, sent: [] });
  expect(other.reason).toContain(NOT_ALLOWED);
});
