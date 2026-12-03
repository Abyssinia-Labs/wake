/// <reference types="vite/client" />
// Guessing at pair, watch and forget (review S1): anyone on the internet
// can reach them, so tries are limited per address and in all.
import type { FunctionReference } from "convex/server";
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "../component/_generated/api.js";
import type { ComponentApi } from "../component/_generated/component.js";
import { hashSecret } from "../component/keys.js";
import schema from "../component/schema.js";
import { handleForget, handlePair, handleWatch } from "./routes.js";

const modules = import.meta.glob(["../component/**/*.ts", "!../component/**/*.test.ts"]);
const component = api as unknown as ComponentApi;
const o = { app: "example" };

function harness() {
  const t = convexTest(schema, modules);
  const ctx = {
    runMutation: (ref: FunctionReference<"mutation">, args: Record<string, unknown>) =>
      t.mutation(ref, args),
  } as unknown as Parameters<typeof handlePair>[0];
  return { t, ctx };
}

const from = (ip: string) => ({ "x-forwarded-for": `10.9.9.9, ${ip}` });
const request = (path: string, body: unknown, headers: Record<string, string>) =>
  new Request(`https://h/wake/v1/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
const guess = (ip: string, code = "ZZZZ-ZZZZ") =>
  request("pair", { code, machine: { name: "m", platform: "darwin" } }, from(ip));

afterEach(() => {
  vi.useRealTimers();
});

describe("pair", () => {
  test("ten tries a minute from one address, then 429 with Retry-After; others still try", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 3, 12, 0, 0));
    const { ctx } = harness();
    for (let i = 0; i < 10; i++) {
      expect((await handlePair(ctx, guess("1.1.1.1"), component, o)).status).toBe(400);
    }
    const refused = await handlePair(ctx, guess("1.1.1.1"), component, o);
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("60");
    expect(await refused.json()).toMatchObject({ error: "rate_limited" });
    expect((await handlePair(ctx, guess("2.2.2.2"), component, o)).status).toBe(400);
    vi.setSystemTime(Date.UTC(2026, 11, 3, 12, 1, 0));
    expect((await handlePair(ctx, guess("1.1.1.1"), component, o)).status).toBe(400);
  });

  test("thirty wrong codes in an hour lock the address out until the hour is out", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 3, 12, 0, 0));
    const { t, ctx } = harness();
    for (let i = 0; i < 30; i++) {
      vi.setSystemTime(Date.UTC(2026, 11, 3, 12, Math.floor(i / 10), 0));
      expect((await handlePair(ctx, guess("1.1.1.1"), component, o)).status).toBe(400);
    }
    vi.setSystemTime(Date.UTC(2026, 11, 3, 12, 30, 0));
    // Even the right code: a locked address learns nothing.
    await t.mutation(api.places.storeCode, {
      agent: "a",
      agentName: "Claude",
      owner: "o",
      codeHash: await hashSecret("AAAA-BBBB"),
      expiresAt: Date.now() + 600_000,
    });
    const locked = await handlePair(ctx, guess("1.1.1.1", "AAAA-BBBB"), component, o);
    expect(locked.status).toBe(429);
    expect(locked.headers.get("retry-after")).toBe("1800");
    expect((await handlePair(ctx, guess("2.2.2.2", "AAAA-BBBB"), component, o)).status).toBe(200);
  });

  test("sixty tries a minute in all, whatever the addresses", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 3, 12, 0, 0));
    const { ctx } = harness();
    for (let i = 0; i < 60; i++) {
      expect((await handlePair(ctx, guess(`10.0.0.${i}`), component, o)).status).toBe(400);
    }
    expect((await handlePair(ctx, guess("10.0.1.1"), component, o)).status).toBe(429);
  });

  test("a body of the wrong shape is refused before anything is counted", async () => {
    const { ctx } = harness();
    for (let i = 0; i < 20; i++) {
      const res = await handlePair(ctx, request("pair", {}, from("1.1.1.1")), component, o);
      expect(res.status).toBe(400);
    }
    expect((await handlePair(ctx, guess("1.1.1.1"), component, o)).status).toBe(400);
  });

  test("limits: false turns them off", async () => {
    const { ctx } = harness();
    for (let i = 0; i < 12; i++) {
      const res = await handlePair(ctx, guess("1.1.1.1"), component, { ...o, limits: false });
      expect(res.status).toBe(400);
    }
  });
});

describe("watch and forget", () => {
  test("are limited as pair is", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 3, 12, 0, 0));
    const { ctx } = harness();
    const watch = () =>
      handleWatch(
        ctx,
        request(
          "watch",
          { code: "ZZZZ-ZZZZ", device: { name: "d", platform: "web" } },
          from("1.1.1.1"),
        ),
        component,
        o,
      );
    for (let i = 0; i < 10; i++) expect((await watch()).status).toBe(400);
    expect((await watch()).status).toBe(429);
    const forget = () =>
      handleForget(
        ctx,
        new Request("https://h/wake/v1/forget", {
          method: "POST",
          headers: { authorization: `Bearer ${"x".repeat(40)}`, ...from("1.1.1.1") },
        }),
        component,
      );
    for (let i = 0; i < 30; i++) expect((await forget()).status).toBe(401);
    expect((await forget()).status).toBe(429);
  });
});

describe("live codes", () => {
  test("an agent holds three live pair codes at most: a fourth spends the oldest", async () => {
    const { t } = harness();
    for (const code of ["AAAA-AAAA", "BBBB-BBBB", "CCCC-CCCC", "DDDD-DDDD"]) {
      await t.mutation(api.places.storeCode, {
        agent: "a",
        agentName: "Claude",
        owner: "o",
        codeHash: await hashSecret(code),
        expiresAt: Date.now() + 600_000,
      });
    }
    const pair = async (code: string) =>
      await t.mutation(api.places.pair, {
        codeHash: await hashSecret(code),
        keyHash: await hashSecret(`key-${code}`),
        machine: "m",
        platform: "darwin",
      });
    expect(await pair("AAAA-AAAA")).toEqual({ refused: "code_invalid" });
    expect(await pair("DDDD-DDDD")).toMatchObject({ agent: "a" });
  });
});
