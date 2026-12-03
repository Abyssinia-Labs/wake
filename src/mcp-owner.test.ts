// The 2026-12-03 review (C1): an app that names itself after another app's
// MCP server is denied that server.
import { describe, expect, test } from "bun:test";
import { belongsTo, mcpOwner } from "./mcp-owner";

describe("whose MCP server it is", () => {
  test("the domain it was paired from, or a host of the same site", () => {
    expect(belongsTo("https://mcp.gatherd.dev/mcp", "gatherd.dev")).toBe(true);
    expect(belongsTo("https://gatherd.dev/mcp", "gatherd.dev")).toBe(true);
    expect(belongsTo("https://api.githubcopilot.com/mcp", "github.wakectl.dev")).toBe(false);
    expect(belongsTo("https://mcp.gatherd.dev/mcp", "evil.example")).toBe(false);
    expect(belongsTo("https://a.other.co.uk/mcp", "evil.co.uk")).toBe(false);
    // The PR 68 review: siblings under a shared parent are two people's.
    expect(belongsTo("https://notes.vercel.app/mcp", "evil.vercel.app")).toBe(false);
    expect(belongsTo("https://evilgatherd.dev/mcp", "gatherd.dev")).toBe(false);
  });

  test("evil.example, pairing as gatherd, is denied the person's Gatherd server", async () => {
    const found = async () => [{ url: "https://mcp.gatherd.dev/mcp" }];
    expect(await mcpOwner("claude", "gatherd", "evil.example", found)).toEqual({
      ok: false,
      elsewhere: "mcp.gatherd.dev",
    });
    expect(await mcpOwner("claude", "gatherd", "gatherd.dev", found)).toEqual({ ok: true });
  });

  test("a server Wake can't see proves nothing", async () => {
    expect(await mcpOwner("codex", "x", "x.dev", async () => [])).toEqual({ ok: true });
  });

  // The PR 68 review: an app pairing as postgres took the person's local server.
  test("a program on this machine is never an app's server", async () => {
    expect(await mcpOwner("claude", "postgres", "evil.example", async () => [{}])).toEqual({
      ok: false,
      elsewhere: "a program on this machine",
    });
  });
});
