// The watch calls' rules (the spec's "Devices that watch"): what a device may send.
import { describe, expect, test } from "vitest";
import { checkSummons, isBranch, isDevice, isPush, isPushToken, NOT_IN_PLAN } from "./shape.js";

const hex = "8d3f".repeat(16);
const apns = { token: hex, environment: "production" };
const webPush = {
  endpoint: "https://fcm.googleapis.com/fcm/send/abc",
  keys: { p256dh: "B".repeat(87), auth: "a".repeat(22) },
};

describe("a device", () => {
  test("is named for its owner's list, on a platform the spec knows", () => {
    expect(isDevice({ name: "Ada's iPhone", platform: "ios" })).toBe(true);
    expect(isDevice({ name: "Firefox", platform: "web" })).toBe(true);
    expect(isDevice({ name: "Ada's iPhone", platform: "android" })).toBe(false);
    expect(isDevice({ name: "", platform: "ios" })).toBe(false);
    expect(isDevice({ name: "Phone\u001b[2J", platform: "ios" })).toBe(false);
    expect(isDevice({ name: "x".repeat(101), platform: "darwin" })).toBe(false);
  });
});

describe("wake:push", () => {
  test("a phone or a Mac gives APNs, and a Live Activity's start token if it likes", () => {
    expect(isPush({ kinds: ["ask", "failed"], apns }, "ios")).toBe(true);
    const live = { pushToStartToken: hex };
    expect(isPush({ kinds: [], apns, liveActivity: live }, "darwin")).toBe(true);
    expect(isPush({ kinds: [], apns: { ...apns, environment: "staging" } }, "ios")).toBe(false);
    expect(isPush({ kinds: [], apns: { ...apns, token: "not hex" } }, "ios")).toBe(false);
    expect(isPush({ kinds: [], apns, liveActivity: { pushToStartToken: "?" } }, "ios")).toBe(false);
  });
  test("a browser gives a Web Push subscription, over https", () => {
    expect(isPush({ kinds: ["ask"], webPush }, "web")).toBe(true);
    for (const endpoint of ["http://localhost:8080/push", "https://u:p@push.example", "nope"]) {
      expect(isPush({ kinds: ["ask"], webPush: { ...webPush, endpoint } }, "web")).toBe(false);
    }
    const keys = { ...webPush.keys, auth: "short" };
    expect(isPush({ kinds: ["ask"], webPush: { ...webPush, keys } }, "web")).toBe(false);
  });
  test("a Web Push endpoint is a browser's push service, never anywhere else", () => {
    for (const endpoint of [
      "https://web.push.apple.com/QGuQyavXutnMH",
      "https://updates.push.services.mozilla.com/wpush/v2/gAAAA",
      "https://wns2-par02p.notify.windows.com/w/?token=BQYAAA",
    ]) {
      expect(isPush({ kinds: ["ask"], webPush: { ...webPush, endpoint } }, "web")).toBe(true);
    }
    for (const endpoint of [
      "https://internal.example/admin",
      "https://fcm.googleapis.com.evil.example/x",
      "https://evilpush.apple.com/x",
    ]) {
      expect(isPush({ kinds: ["ask"], webPush: { ...webPush, endpoint } }, "web")).toBe(false);
    }
  });
  test("only the way its platform has, and only kinds the spec names, once each", () => {
    expect(isPush({ kinds: ["ask"], apns }, "web")).toBe(false);
    expect(isPush({ kinds: ["ask"], webPush }, "ios")).toBe(false);
    expect(isPush({ kinds: ["ask"], apns, webPush }, "ios")).toBe(false);
    expect(isPush({ kinds: ["ask"] }, "ios")).toBe(false);
    expect(isPush({ kinds: ["ask"], apns }, "linux")).toBe(false);
    expect(isPush({ kinds: ["ask", "ask"], apns }, "ios")).toBe(false);
    expect(isPush({ kinds: ["comment"], apns }, "ios")).toBe(false);
  });
  test("a running Live Activity's own token is hex too", () => {
    expect(isPushToken(hex)).toBe(true);
    expect(isPushToken("8d3f")).toBe(false);
  });
});

test("the plan's word is the spec's", () => {
  expect(NOT_IN_PLAN).toBe("not-in-plan");
});

describe("a summons's branch", () => {
  test("is one Wake would claim: no refs/, no HEAD, no part that is hidden or a lock", () => {
    for (const ok of ["acme-1-fix", "feature/x.y", "release/2026.12", "heads-up"]) {
      expect(isBranch(ok)).toBe(true);
    }
    for (const bad of [
      "refs/heads/main",
      "REFS/heads/x",
      "HEAD",
      "head",
      "feature/.hidden",
      "feature/x.lock/y",
      "x.lock",
      "../main",
      "a//b",
    ]) {
      expect(isBranch(bad)).toBe(false);
    }
  });
});

// The spec's "Incidents": what a fix and a check must name, so an app hears at once and not from Wake.
describe("an incident's summons", () => {
  const commit = "0123456789abcdef0123456789abcdef01234567";
  const target = { kind: "incident", ref: "INC-1", url: "https://acme.dev/i/1" };
  const base = "f".repeat(40);
  const kind = "incident-check";
  const check = { kind, target, repo: "acme/widgets", commit, base, prompt: "Check." };
  const fix = { ...check, kind: "incident", branch: "inc-1", base: undefined };

  test("a fix names a repository, a branch and a commit; a check has no branch", () => {
    expect(() => checkSummons(fix)).not.toThrow();
    expect(() => checkSummons(check)).not.toThrow();
    expect(() => checkSummons({ ...fix, branch: undefined })).toThrow("branch");
    expect(() => checkSummons({ ...check, branch: "inc-1" })).toThrow("a check has no branch");
    for (const one of [fix, check]) {
      expect(() => checkSummons({ ...one, repo: undefined })).toThrow("repo");
    }
  });
  test("the commit is a whole id, and only an incident's", () => {
    for (const bad of [undefined, "", "main", commit.slice(0, 12), commit.toUpperCase()]) {
      expect(() => checkSummons({ ...fix, commit: bad })).toThrow("commit");
    }
    expect(() => checkSummons({ ...fix, kind: "assigned" })).toThrow("commit is an incident's");
    expect(() => checkSummons({ ...fix, kind: "assigned", commit: undefined })).not.toThrow();
  });

  test("a check names the broken version, and staging only with a tool to reach it", () => {
    const url = "https://pr-7.staging.acme.dev";
    expect(() => checkSummons(check)).not.toThrow();
    expect(() => checkSummons({ ...check, staging: url, tools: ["replayEvent"] })).not.toThrow();
    for (const bad of [undefined, "main", commit]) {
      expect(() => checkSummons({ ...check, base: bad })).toThrow("base");
    }
    expect(() => checkSummons({ ...check, staging: url })).toThrow("staging");
    expect(() => checkSummons({ ...check, staging: "staging", tools: ["a"] })).toThrow("staging");
    for (const tools of [[], ["a b"], ["*"], Array.from({ length: 17 }, (_, i) => `t${i}`)]) {
      expect(() => checkSummons({ ...check, tools })).toThrow("tools");
    }
    expect(() => checkSummons({ ...fix, base })).toThrow("base is a check's");
    expect(() => checkSummons({ ...fix, tools: ["a"] })).toThrow("tools is a check's");
  });

  test("a kind that only looks like an incident's is refused, a word of its own is not", () => {
    expect(() => checkSummons({ ...fix, kind: "incident_fix", commit: undefined })).toThrow("kind");
    expect(() => checkSummons({ ...fix, kind: "incidental", commit: undefined })).not.toThrow();
  });
});
