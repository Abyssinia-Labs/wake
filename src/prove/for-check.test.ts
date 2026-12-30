// A proof on its way to the app (for-check.ts): for the run it goes with
// and over its place alone, kept on this machine too, and what the answer
// says when there is none.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { defaults } from "../config";
import type { AnyProof, Proof, Taken } from "../contract-prove";
import { exec } from "../exec";
import type { RunOptions } from "../run";
import {
  answered,
  app,
  check,
  clone,
  dir,
  fixed,
  live,
  newHome,
  paths,
  REPO,
  setUp,
  start,
  tearDown,
} from "../test-incident";
import { type ProveWork, proveAnswer } from "./for-check";
import { shows } from "./prove";
import { named } from "./test-prove";

beforeAll(setUp);
afterAll(tearDown);
beforeEach(newHome);

const DOMAIN = "app.example";
const setting = { repo: REPO, folder: "", runner: "bun" as const };
const proofs = { [DOMAIN]: [setting] };
const proof = (before: "passed" | "failed", after: "passed" | "failed"): Proof => ({
  what: "test",
  name: "src/save.test.ts > saves twice",
  earlier: { files: [], more: 0 },
  before: { commit: live, result: before },
  after: { commit: fixed, result: after },
});
const shown = proof("failed", "passed");

type Case = {
  work?: ProveWork;
  sent?: AnyProof[];
  answers?: (Taken | null)[];
  over?: Partial<RunOptions>;
};

async function ask({ work, sent = [], answers = [], over = {} }: Case) {
  const said: string[] = [];
  const config = { ...defaults(), proofs };
  const why = await proveAnswer(
    check(fixed),
    app("codex"),
    named,
    {
      clone,
      cwd: join(dir, "d", "candidate"),
      desk: join(dir, "d"),
    },
    {
      config,
      paths,
      deps: {
        exec,
        herdrUp: async () => true,
        newId: () => "1",
        claude: async () => ({ ok: true }),
      },
      onStart: () => {},
      left: () => 60_000,
      onEvent: (line) => said.push(line),
      prove: async (one) => {
        sent.push(one);
        return answers.shift() ?? null;
      },
      ...over,
    },
    work ?? (async () => ({ proof: shown })),
  );
  return { why, said: said.join("\n"), sent };
}
const kept = async (): Promise<unknown> =>
  await Bun.file(join(paths.home, "proofs.json"))
    .json()
    .catch(() => []);

test("goes to the app as Wake made it, for both commits of the summons", async () => {
  let asked: Parameters<ProveWork>[0] | undefined;
  const { why, sent, said } = await ask({
    answers: [{ taken: true }],
    work: async (o) => {
      asked = o;
      return { proof: shown };
    },
  });
  expect(why).toBeUndefined();
  expect(sent).toEqual([shown]);
  expect(said).toContain("failed without the fix, passed with it, sent to the app");
  expect(asked).toMatchObject({ base: live, commit: fixed, repo: REPO, test: named, clone });
  expect(asked?.settings).toEqual([setting]);
  expect(await kept()).toMatchObject([
    { summons: "check", app: DOMAIN, taken: true, proof: shown },
  ]);
});

test("an app without `wake:prove`, or one that won't take it: it stays here, and the answer says so", async () => {
  const none = await ask({ answers: [null, null] });
  // The same one twice, since one answer can get lost.
  expect(none.sent).toEqual([shown, shown]);
  expect(none.why).toContain("the app takes none");
  expect(none.said).toContain("kept on this machine only");
  const refused = await ask({ answers: [{ taken: false, why: "over" }] });
  expect(refused.sent).toHaveLength(1);
  expect(refused.why).toContain("didn't take Wake's (over)");
  expect(await kept()).toMatchObject([{ taken: false }, { taken: false }]);
}, 20_000);

test("one against the yes goes there too, and the answer says it", async () => {
  for (const [before, after, why] of [
    ["passed", "passed", "the test passes without the fix too"],
    ["failed", "failed", "the test fails with the fix"],
  ] as const) {
    const against = proof(before, after);
    expect(shows(against)).toBe(false);
    const asked = await ask({
      answers: [{ taken: true }],
      work: async () => ({ proof: against }),
    });
    expect(asked.sent).toEqual([against]);
    expect(asked.why).toContain(why);
  }
});

test("nothing is run or sent where the owner didn't say so, or no longer does", async () => {
  const never: ProveWork = async () => {
    throw new Error("nothing should run");
  };
  const { why, said } = await ask({
    work: never,
    over: { readConfig: async () => ({ ...defaults(), proofs: {} }) },
  });
  expect(why).toBeUndefined();
  expect(said).toContain(`wakectl proofs allow ${REPO} --test bun|vitest --app ${DOMAIN}`);
  expect(await kept()).toEqual([]);
});

test("a stop while it was made sends nothing", async () => {
  const stopper = new AbortController();
  const { sent } = await ask({
    over: { signal: stopper.signal },
    work: async () => {
      stopper.abort();
      return { proof: shown };
    },
  });
  expect(sent).toEqual([]);
  expect(await kept()).toEqual([]);
});

test("a check's yes says why Wake has no proof of it, and a no needs none", async () => {
  const sent: AnyProof[] = [];
  const options = {
    prove: async (one: AnyProof) => {
      sent.push(one);
      return { taken: true } as const;
    },
  };
  const run = async (verdict: string) =>
    await start(check(fixed), "codex", async () => answered(verdict), {
      config: { proofs },
      options,
    });
  const yes = await run("yes");
  expect(yes.outcome).toBe("done");
  expect(yes.reason).toStartWith(
    `yes ${fixed} evidence=none: No proof: live.test.ts isn't a file in the fix. The test is live`,
  );
  expect((await run("no")).reason).toBe(`no ${fixed} evidence=none: Saving works again.`);
  expect(sent).toEqual([]);
});

test("whatever goes wrong while a proof is made, the check keeps its answer", async () => {
  const broken = await ask({
    over: {
      readConfig: async () => {
        throw new Error("the config is no JSON");
      },
    },
  });
  expect(broken.why).toBe("Wake hit an error on its machine");
  expect(broken.said).toContain("making a proof stopped: the config is no JSON");
  expect(broken.sent).toEqual([]);
});
