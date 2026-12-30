// What a check's answer becomes by what Wake saw on staging: a yes that named
// a page nobody could look at is none, and nothing else there changes it.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { nextIncidents } from "../commands/incidents";
import { withStaging } from "../commands/staging";
import { defaults } from "../config";
import type { AnyProof } from "../contract-prove";
import { check, fixed, newHome, REPO, setUp, start, tearDown } from "../test-incident";
import type { LookWork } from "./look-for-check";

beforeAll(setUp);
afterAll(tearDown);

const DOMAIN = "app.example";
const ORIGIN = "https://staging.example";
const plain = { repo: REPO, origin: ORIGIN, commitAt: "/version" };
const repos = { [DOMAIN]: [REPO] };
const incidents = nextIncidents({ ...defaults(), repos }, "allow", DOMAIN, REPO);
const requests = withStaging(incidents, DOMAIN, plain);
const pictures = withStaging(incidents, DOMAIN, { ...plain, pictures: true });
const seen: LookWork["picture"] = async ({ commit }) => ({
  seen: { detail: "1280 by 800", after: { commit, jpeg: new Uint8Array([0xff, 0xd8]) } },
});

async function ends(o: {
  verdict?: string;
  picture?: LookWork["picture"];
  config?: typeof pictures;
  request?: boolean;
  takes?: boolean;
}) {
  // A commit gets two checks on a machine, and no more.
  newHome();
  const sent: AnyProof[] = [];
  const said: string[] = [];
  let looked = 0;
  const { staging } = o.config ?? pictures;
  const outcome = await start(
    check(fixed),
    "codex",
    async () => ({
      ok: true,
      said: JSON.stringify({
        commit: fixed,
        verdict: o.verdict ?? "yes",
        reason: "Saving works again.",
        test: { file: "live.test.ts", name: "saves twice" },
        request: o.request ? { method: "GET", path: "/a" } : null,
        picture: { path: "/orders", signedIn: false },
      }),
    }),
    {
      config: { staging },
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
  return { ...outcome, looked, sent, said: said.join("\n") };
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
    expect(await ends({ config })).toMatchObject({ outcome: "done", looked: 0 });
  }
});
