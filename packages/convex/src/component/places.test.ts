/// <reference types="vite/client" />
// Which machine a place key is (`places.ofKey`), for a host that goes by it.
import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api } from "./_generated/api.js";
import { hashSecret, newPairCode, newPlaceKey } from "./keys.js";
import schema from "./schema.js";

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts"]);

test("a key is one machine of the list, and none once it opens nothing", async () => {
  const t = convexTest(schema, modules);
  const pair = async (machine: string, tool: "claude" | "codex"): Promise<string> => {
    const [codeHash, key] = [await hashSecret(newPairCode()), newPlaceKey("ex_")];
    const code = { agent: "agent-1", agentName: "Claude", owner: "ada", tool, codeHash };
    await t.mutation(api.places.storeCode, { ...code, expiresAt: Date.now() + 600_000 });
    const keyHash = await hashSecret(key);
    await t.mutation(api.places.pair, { codeHash, keyHash, machine, platform: "darwin" });
    return key;
  };
  const studio = await pair("studio", "claude");
  const mini = await pair("mini", "codex");
  const list = await t.query(api.places.list, { agent: "agent-1" });
  for (const [key, machine] of [
    [studio, "studio"],
    [mini, "mini"],
  ] as const) {
    const listed = list.find((one) => one.machine === machine);
    expect(await t.query(api.places.ofKey, { key })).toEqual({ ...listed, agent: "agent-1" });
  }
  await t.mutation(api.places.forget, { keyHash: await hashSecret(mini) });
  for (const key of [mini, newPlaceKey("ex_"), "wrong"]) {
    await expect(t.query(api.places.ofKey, { key })).rejects.toThrow("UNPAIRED");
  }
});
