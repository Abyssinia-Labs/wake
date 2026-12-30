import { describe, expect, test } from "bun:test";
import { type Change, checkLinks, checkPaths } from "./check";
import { commitText, quiet, readMessage } from "./message";
import { isSecretFile, secretsIn } from "./secrets";

const added = (path: string, after = "100644"): Change => ({
  path,
  before: "000000",
  after,
  beforeId: "0",
  afterId: "1",
});

describe("paths", () => {
  test("a workflow or git folder is one in any case, or with characters nobody sees", () => {
    for (const path of [
      ".GitHub/Workflows/x.yml",
      ".github",
      ".github/workflows",
      "a/.GIT/config",
      "a/git~1/config",
      ".git\u200chub/workflows/x.yml",
      ".gitmodules",
      "a/.gitattributes",
    ]) {
      expect(checkPaths([added(path)])).toHaveLength(1);
    }
    expect(checkPaths([added("vendor/lib", "160000")])[0]).toContain("submodule");
    const fine = [".github/CODEOWNERS", ".gitignore", "docs/workflows/ci.yml", ".env.example"];
    expect(checkPaths(fine.map((path) => added(path)))).toEqual([]);
  });

  test("a link is followed through every other one, in the tree as it will be", () => {
    /** Which of `now` leave, when `touched` are the run's. */
    const out = (
      now: Record<string, string>,
      touched = Object.keys(now),
      old: Record<string, string> = {},
    ): number =>
      checkLinks(
        touched.map((path) => added(path, "120000")),
        new Map(Object.entries(old)),
        new Map(Object.entries(now)),
      ).length;
    expect(out({ "a/b/link": "../../c" })).toBe(0);
    expect(out({ "a/b/link": "../../../c" })).toBe(1);
    expect(out({ "a/link": "b/../c", link: "." })).toBe(0);
    expect(out({ link: "~/x" })).toBe(1);
    expect(out({ "a/link": "../.GIT/hooks" })).toBe(1);
    expect(out({ a: "b", b: "a" })).toBe(2);
    // The PR 80 review, item 6: a new link through one that was there and leaves.
    const there = { out: "/etc" };
    expect(out({ ...there, new: "OUT/passwd" }, ["new"], there)).toBe(1);
    expect(out({ ...there, new: "in" }, ["new"], there)).toBe(0);
    // One that was fine leaves once a folder it passes through is a link.
    const fine = { "a/x": "d/../../z" };
    expect(out({ ...fine, "a/d": "../b" }, ["a/d"], fine)).toBe(1);
  });

  test("a name that is itself a secret isn't repeated", () => {
    const token = `ghp_${"aBcd".repeat(9)}1234`;
    const said = checkPaths([added(`docs/my_${token}.txt`)]);
    expect(said).toEqual(["it has a file whose name looks like a secret"]);
  });
});

describe("secrets", () => {
  // Put together here, so no file of ours has one.
  const random = ["q8Zr2LmX", "v0Tn5KdW", "y7Hb3PcJ"].join("");
  test("known shapes, named values and passwords in URLs", () => {
    const found = (text: string): string | undefined => secretsIn(text)[0]?.kind;
    expect(found(`-----BEGIN OPENSSH ${"PRIVATE"} KEY-----\nabc`)).toBe("a private key");
    expect(found(`AKIA${"Q7RZ2LMXV0TN5KDW"}`)).toBe("an AWS key");
    expect(found(`sk_${"live"}_${random}`)).toBe("a Stripe key");
    expect(found(`sk-ant-${random}${random}`)).toBe("an AI provider's key");
    expect(found(`const apiKey = "${random}";`)).toBe("a key or password");
    expect(found(`export DEPLOY_TOKEN=${random}`)).toBe("a key or password");
    expect(found(`postgres://app:${random}@db.acme.dev/x`)).toBe("a password in a URL");
    // UTF-16, as latin1 reads it.
    expect(found([...`"token": "${random}"`].join("\0"))).toBe("a key or password");
  });

  test("not code about secrets, placeholders or a local database", () => {
    for (const text of [
      "const token = process.env.GITHUB_TOKEN_2;",
      'const token = "your-token-goes-here-1234";',
      'apiKey: "aaaaaaaaaaaaaaaaaaaaaaaa1"',
      `ghp_${"x".repeat(36)}`,
      "postgres://postgres:postgres1@localhost:5432/x",
      "AKIAIOSFODNN7EXAMPLE",
      `"integrity": "sha512-${random}${random}=="`,
    ]) {
      expect(secretsIn(text)).toEqual([]);
    }
  });

  test("files secrets are kept in, by name", () => {
    for (const path of [".env", "a/.env.production", "x.pem", "home/id_ed25519"]) {
      expect(isSecretFile(path)).toBe(true);
    }
    for (const path of ["env.ts", ".env.example", "src/keys.ts"]) {
      expect(isSecretFile(path)).toBe(false);
    }
  });
});

describe("the message", () => {
  test("is text: bounded, with nothing hidden and nobody mentioned", () => {
    expect(quiet("@a \\@b _@c_ &#64;d &#x40;e &commat;f x@y.z `@g`")).toBe(
      "@\u200ba \\@\u200bb _@\u200bc_ @\u200bd @\u200be @\u200bf x@y.z `@\u200bg`",
    );
    const m = readMessage(`\n\u001b[31m--repo=evil/x\u202e\n\n<!-- hidden -->${"b".repeat(9_000)}`);
    expect(m?.title).toBe("[31m--repo=evil/x");
    expect(m?.body.startsWith("< !-- hidden")).toBe(true);
    expect(m?.body.length).toBe(8_000);
    expect(readMessage(`${"t".repeat(300)}\n`)?.title.length).toBe(100);
    expect(readMessage("--repo=evil/x")?.title).toBe("repo=evil/x");
    expect(readMessage(" \n#\n")).toBeNull();
  });

  test("carries no trailer but Wake's own", () => {
    const m = readMessage("Do it\n\nSigned-off-by: Someone Else <s@example.com>");
    expect(m && commitText(m).trim().split("\n\n").at(-1)).toBe(
      "Co-authored-by: Codex <noreply@openai.com>",
    );
  });
});
