// The bridge's cron sweeps (PR 69): wake-server 0.6 ends quiet claims and
// untaken summonses, and deletes what is done with, only in a sweep, so a
// bridge with no sweep would keep every lease and deadline dead.
import { expect, onTestFinished, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { Wake } from "@abyssinia-labs/wake-server";
import { drizzleStore, WAKE_TABLES_SQL } from "@abyssinia-labs/wake-server/drizzle";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createSweep } from "./app";
import { asksIn, GITHUB_TABLES_SQL } from "./db";
import { GITHUB_KV_SQL, kvInPg } from "./kv";

const DAY = 24 * 3_600_000;
const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs1", format: "pem" })
  .toString();

test("the scheduled sweep drops a summons nobody took in a week", async () => {
  const client = new PGlite();
  onTestFinished(() => client.close());
  await client.exec(WAKE_TABLES_SQL + GITHUB_TABLES_SQL + GITHUB_KV_SQL);
  const db = drizzle(client);
  const storage = { store: drizzleStore(db), asks: asksIn(db), kv: kvInPg(db) };
  let now = Date.now();
  const clock = () => now;
  const wake = new Wake({ app: "github", store: storage.store, keyPrefix: "ghw_", now: clock });
  const id = await wake.summon({
    agent: "agent-1",
    owner: "ada",
    askedBy: "ada",
    scope: "acme",
    subject: "acme/widgets#1",
    kind: "mentioned",
    target: {
      kind: "issue",
      ref: "acme/widgets#1",
      url: "https://github.com/acme/widgets/issues/1",
    },
    prompt: "Read the issue.",
  });
  const github = async (): Promise<Response> => new Response("{}", { status: 404 });
  const sweep = createSweep(
    storage,
    { appId: "1", privateKey },
    github as unknown as typeof fetch,
    clock,
  );
  expect((await sweep()).changed).toBe(0);
  expect((await wake.forOwner({ owner: "ada" })).map((one) => [one.id, one.state])).toEqual([
    [id, "open"],
  ]);
  now += 8 * DAY;
  const swept = await sweep();
  expect(swept.done).toBe(true);
  expect(swept.changed).toBeGreaterThan(0);
  // Dropped: no longer among the owner's live summonses.
  expect(await wake.forOwner({ owner: "ada" })).toEqual([]);
});
