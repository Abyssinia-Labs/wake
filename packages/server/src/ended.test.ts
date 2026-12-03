// The host hears every end of a summons through `hooks.ended`, whatever
// ends it, so its own record moves with ours (review of PR 69, #1); and
// `finish` says whether it ended anything. On Postgres and on SQLite.
import { describe, expect, test } from "bun:test";
import { ask, pairedKey, STORES, testWake } from "./test-db";

const DAY = 24 * 3_600_000;

for (const kind of STORES) {
  describe(kind, () => {
    test("settle, the owner's no, a finish, a deadline and a revoke each tell the host", async () => {
      const ended: string[] = [];
      const { wake, advance } = await testWake(kind, {
        hooks: {
          ended: (row) => void ended.push(`${row.subject} ${row.state} ${row.reason ?? ""}`),
        },
      });
      const key = await pairedKey(wake);
      await wake.summon(ask({ subject: "settled" }));
      await wake.settle({ subject: "settled", state: "dropped", reason: "Closed." });
      const no = await wake.summon(ask({ subject: "refused", askedBy: "bo" }));
      await wake.answer({ id: no, yes: false });
      const run = await wake.summon(ask({ subject: "finished" }));
      await wake.claim(key, run);
      expect(await wake.finish(key, "no-such-summons", "done")).toBe(false);
      expect(await wake.finish(key, run, "done")).toBe(true);
      expect(await wake.finish(key, run, "done")).toBe(false);
      await wake.summon(ask({ subject: "late" }));
      advance(8 * DAY);
      await wake.sweep();
      await wake.summon(ask({ subject: "revoked" }));
      await wake.revokeAgent("agent-1");
      expect(ended.sort()).toEqual([
        "finished done ",
        "late dropped No machine took it in 7 days.",
        "refused dropped The owner said no.",
        "revoked dropped The agent was revoked.",
        "settled dropped Closed.",
      ]);
    });

    test("a revoked agent can't be summoned", async () => {
      const { wake } = await testWake(kind);
      await wake.revokeAgent("agent-1");
      await expect(wake.summon(ask())).rejects.toThrow("AGENT_UNAVAILABLE");
    });
  });
}
