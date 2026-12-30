/// <reference types="vite/client" />
// A host with the component in it, and a machine that runs its checks.
import { convexTest } from "convex-test";
import { hashSecret, newPairCode, newPlaceKey } from "../src/component/keys.js";
import schema from "../src/component/schema.js";
import { components } from "./convex/_generated/api.js";

const app = import.meta.glob("./convex/**/*.*s");
const component = import.meta.glob(["../src/component/**/*.ts", "!../src/component/**/*.test.ts"]);
export const FIX = "a".repeat(40);
export const BASE = "b".repeat(40);

export function harness() {
  const t = convexTest(undefined, app);
  t.registerComponent("wake", schema, component);
  return t;
}
export type Harness = ReturnType<typeof harness>;

export async function paired(t: Harness): Promise<string> {
  const code = await hashSecret(newPairCode());
  const key = newPlaceKey("ex_");
  await t.run(async (ctx) => {
    await ctx.runMutation(components.wake.places.storeCode, {
      agent: "agent-1",
      agentName: "Codex",
      owner: "ada",
      codeHash: code,
      expiresAt: Date.now() + 600_000,
    });
    await ctx.runMutation(components.wake.places.pair, {
      codeHash: code,
      keyHash: await hashSecret(key),
      machine: "Ada's Mac",
      platform: "darwin",
    });
    await ctx.runMutation(components.wake.wire.takesIncidents, { key });
  });
  return key;
}

export const summon = async (t: Harness, over: Record<string, unknown> = {}): Promise<string> =>
  await t.run(
    async (ctx) =>
      await ctx.runMutation(components.wake.summonses.summon, {
        agent: "agent-1",
        owner: "ada",
        askedBy: "ada",
        subject: "check-1",
        kind: "incident-check",
        target: { kind: "incident", ref: "INC-1", url: "https://acme.dev/i/1" },
        repo: "acme/widgets",
        commit: FIX,
        base: BASE,
        prompt: "Read INC-1.",
        ...over,
      }),
  );
export const claim = async (t: Harness, key: string, id: string) =>
  await t.run(
    async (ctx) => await ctx.runMutation(components.wake.wire.claimIncident, { key, id }),
  );
