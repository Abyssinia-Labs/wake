// The spec's "Incidents" on the app's side: only a Wake that says it takes
// them is ever shown one or handed one, nothing else hides them, and only a
// check's own run can answer it.
import { describe, expect, test } from "bun:test";
import { wakeHandler } from "./handler";
import { announce, ask, pairedKey, STORES, testWake } from "./test-db";

const FIX = "a".repeat(40);
const BASE = "b".repeat(40);
const fix = (over: Record<string, unknown> = {}) =>
  ask({ subject: "inc-1", kind: "incident", commit: BASE, ...over });
const check = (over: Record<string, unknown> = {}) =>
  ask({
    subject: "check-1",
    kind: "incident-check",
    branch: undefined,
    commit: FIX,
    base: BASE,
    ...over,
  });
const YES = { incidents: true };

for (const kind of STORES) {
  describe(kind, () => {
    async function ready() {
      const made = await testWake(kind);
      const key = await pairedKey(made.wake);
      await announce(made.wake, key);
      return { ...made, key };
    }

    test("a fix and a check reach the place whole, first in the list", async () => {
      const { wake, key, advance } = await ready();
      await wake.summon(ask());
      advance(1000);
      const id = await wake.summon(fix());
      const staging = "https://pr-7.staging.acme.dev";
      const second = await wake.summon(check({ staging, tools: ["replayEvent"] }));
      const listed = await wake.pending(key, YES);
      expect(listed).toHaveLength(3);
      expect(listed.find((one) => one.id === id)).toMatchObject({
        branch: "acme-1-fix",
        commit: BASE,
      });
      const checking = listed.find((one) => one.id === second);
      expect(checking).toMatchObject({
        repo: "acme/widgets",
        commit: FIX,
        base: BASE,
        staging,
        tools: ["replayEvent"],
      });
      expect(checking).not.toHaveProperty("branch");
      expect(listed[2]?.kind).toBe("assigned");
    });

    test("a Wake that doesn't ask is neither shown an incident nor handed one", async () => {
      const { wake, key } = await ready();
      const id = await wake.summon(fix());
      const ordinary = await wake.summon(ask());
      expect((await wake.pending(key)).map((one) => one.id)).toEqual([ordinary]);
      expect(await wake.claim(key, id)).toEqual({ claimed: false });
      expect((await wake.forSubject("inc-1"))[0]?.state).toBe("open");
      expect((await wake.claim(key, id, YES)).claimed).toBe(true);
    });

    test("over HTTP too: the list, the stream and the claim, each only when asked", async () => {
      const { wake, key } = await ready();
      const handle = wakeHandler(wake, { pollMs: 50, pingMs: 30 });
      const authorization = `Bearer ${key}`;
      const id = await wake.summon(fix());
      const at = (path: string, init: RequestInit = {}): Promise<Response | null> =>
        handle(
          new Request(`https://acme.dev/wake/v1/${path}`, {
            ...init,
            headers: { accept: "application/json", authorization, ...init.headers },
          }),
        );
      expect(await (await at("pending"))?.json()).toEqual([]);
      expect(await (await at("pending?incidents=1"))?.json()).toMatchObject([{ id }]);
      const first = async (path: string): Promise<string> => {
        const res = await at(path, { headers: { accept: "text/event-stream" } });
        const reader = res?.body?.getReader();
        const { value } = (await reader?.read()) ?? {};
        await reader?.cancel();
        return new TextDecoder().decode(value);
      };
      expect(await first("pending")).toBe("event: pending\ndata: []\n\n");
      expect(await first("pending?incidents=1")).toContain(id);
      const claim = (body: unknown) =>
        at("claim", {
          method: "POST",
          body: JSON.stringify(body),
          headers: { "content-type": "application/json" },
        });
      expect(await (await claim({ id }))?.json()).toEqual({ claimed: false });
      expect(await (await claim({ id, incidents: true }))?.json()).toMatchObject({ claimed: true });
    });

    test("with no machine that takes incidents the app hears so, and nothing waits", async () => {
      const { wake } = await testWake(kind);
      await expect(wake.summon(fix())).rejects.toThrow("NO_INCIDENT_PLACE");
      const key = await pairedKey(wake);
      // An older Wake listens, lists and claims, and still takes none.
      await wake.pending(key);
      await expect(wake.summon(fix())).rejects.toThrow("NO_INCIDENT_PLACE");
      await announce(wake, key);
      await wake.summon(fix());
      await wake.forget(key);
      await expect(wake.summon(check())).rejects.toThrow("NO_INCIDENT_PLACE");
      expect(await wake.forSubject("check-1")).toEqual([]);
    });

    test("only the owner's own ask starts one: nobody is asked to approve it later", async () => {
      const { wake } = await ready();
      await expect(wake.summon(fix({ askedBy: "bo" }))).rejects.toThrow("askedBy is the owner");
    });

    test("fifty older asks don't hide an incident", async () => {
      const { wake, key, advance } = await ready();
      for (let i = 0; i < 50; i++) await wake.summon(ask({ subject: `ticket-${i}` }));
      advance(1000);
      const id = await wake.summon(fix());
      const listed = await wake.pending(key, YES);
      expect(listed[0]?.id).toBe(id);
      expect(listed).toHaveLength(51);
    });

    test("one no machine takes in an hour fails, and says why", async () => {
      const { wake, advance } = await ready();
      await wake.summon(fix());
      advance(59 * 60_000);
      await wake.sweep();
      expect((await wake.forSubject("inc-1"))[0]?.state).toBe("open");
      advance(2 * 60_000);
      await wake.sweep();
      expect((await wake.forSubject("inc-1"))[0]).toMatchObject({
        state: "failed",
        reason: expect.stringContaining("No machine that takes incidents"),
      });
    });

    // The second PR 81 review: it stayed claimable until a sweep came by.
    test("past its hour it is neither listed nor claimed, sweep or no sweep", async () => {
      const { wake, key, advance } = await ready();
      const id = await wake.summon(fix());
      const ordinary = await wake.summon(ask());
      advance(70 * 60_000);
      expect((await wake.pending(key, YES)).map((one) => one.id)).toEqual([ordinary]);
      expect(await wake.claim(key, id, YES)).toEqual({ claimed: false });
      expect((await wake.forSubject("inc-1"))[0]?.state).toBe("failed");
      expect((await wake.claim(key, ordinary, YES)).claimed).toBe(true);
      // Claimed in time, a second claim ends nothing.
      expect(await wake.claim(key, ordinary, YES)).toEqual({ claimed: false });
      expect((await wake.forSubject("ticket-1"))[0]?.state).toBe("claimed");
    });

    test("a check is done only with a yes or a no for its own commit", async () => {
      const { wake, key } = await ready();
      for (const [reason, state] of [
        [`yes ${FIX} evidence=none: The test is "saves".`, "done"],
        [`no ${FIX} evidence=none: it breaks login`, "done"],
        [`yes ${BASE} evidence=none: fine`, "failed"],
        [`unsure ${FIX} evidence=none: no idea`, "failed"],
        [`It said: yes ${FIX} evidence=none: fine`, "failed"],
        // It says what it rests on, and nothing else is known yet.
        [`yes ${FIX}: fine`, "failed"],
        [`yes ${FIX} evidence=proved: fine`, "failed"],
        // One line, with a reason in it, and all of it an answer.
        [`yes ${FIX} evidence=none: fine\nno ${FIX} evidence=none: broken`, "failed"],
        [`yes ${FIX} evidence=none: fine\u2028no`, "failed"],
        [`yes ${FIX} evidence=none: `, "failed"],
        [`yes ${FIX} evidence=none:   `, "failed"],
        [`yes ${FIX} evidence=none: \u200b`, "failed"],
        // Matched as it was sent, with nothing taken out of it first.
        [`\u200byes ${FIX} evidence=none: fine`, "failed"],
        [`yes ${FIX} evi\u200bdence=none: fine`, "failed"],
        [`yes ${FIX} evidence=none: fi\u200bne`, "failed"],
        [` yes ${FIX} evidence=none: fine`, "failed"],
        [undefined, "failed"],
      ] as const) {
        const subject = `check-${reason}`;
        const id = await wake.summon(check({ subject }));
        await wake.claim(key, id, YES);
        await wake.finish(key, id, "done", reason);
        const [row] = await wake.forSubject(subject);
        expect(row?.state).toBe(state);
        if (state === "failed") expect(row?.reason).not.toMatch(/^yes/);
      }
    });

    test("settling a check never answers it", async () => {
      const { wake } = await ready();
      await wake.summon(check());
      await wake.settle({
        subject: "check-1",
        state: "done",
        reason: `yes ${FIX} evidence=none: fine`,
      });
      expect((await wake.forSubject("check-1"))[0]?.state).toBe("dropped");
    });
  });
}
