import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Check, checkName, checksIn, titleOf, verdict } from "../scripts/mac-check";
import { signAdHoc } from "../scripts/sign-mac";

const LATEM = 5520242;
const check = (over: Partial<Check> = {}): Check => ({
  id: 1,
  app: LATEM,
  status: "completed",
  conclusion: "success",
  title: "sha256 aa bb",
  ...over,
});

describe("what a Mac said of a release", () => {
  const want = "sha256 aa bb";

  test("passes for the very files it tested", () => {
    expect(verdict([check()], want)).toEqual({ is: "passed" });
  });

  test("is nothing yet without a finished answer of latem's", () => {
    expect(verdict([], want)).toEqual({ is: "none" });
    expect(verdict([check({ status: "in_progress", conclusion: null })], want).is).toBe("none");
    expect(verdict([check({ app: 15368 })], want).is).toBe("none");
  });

  test("refuses a failed test and other files", () => {
    expect(verdict([check({ conclusion: "failure" })], want).is).toBe("refused");
    expect(verdict([check({ title: "sha256 aa cc" })], want).is).toBe("refused");
  });

  test("goes by the newest answer, in whatever order they come", () => {
    const failed = check({ id: 2, conclusion: "failure" });
    expect(verdict([failed, check({ id: 1 })], want).is).toBe("refused");
    expect(verdict([check({ id: 3 }), failed], want).is).toBe("passed");
  });

  test("reads GitHub's answer, and nothing into one that isn't", () => {
    const run = {
      id: 7,
      app: { id: LATEM },
      status: "completed",
      conclusion: "success",
      output: { title: "t" },
    };
    expect(checksIn({ check_runs: [run, null, { id: "7" }] })).toEqual([
      check({ id: 7, title: "t" }),
    ]);
    for (const body of [null, "<html>", {}, { check_runs: 1 }]) expect(checksIn(body)).toEqual([]);
  });

  test("names the version, and every file in order", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wake-mac-"));
    await Bun.write(join(dir, "a"), "a");
    await Bun.write(join(dir, "b"), "b");
    const sha = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");
    expect(await titleOf([join(dir, "a"), join(dir, "b")])).toBe(`sha256 ${sha("a")} ${sha("b")}`);
    expect(checkName("v1.2.3")).toBe("release test v1.2.3");
  });
});

/** The least an executable has to hold: two segments and a place for a signature. */
function executable(cpu: number, start: number): Uint8Array {
  const out = new Uint8Array(start + 64).fill(7, 32 + 72 * 2 + 16, start);
  const v = new DataView(out.buffer);
  const words = (at: number, ...n: number[]) => n.map((x, i) => v.setUint32(at + i * 4, x, true));
  words(0, 0xfeedfacf, cpu, 0, 2, 3, 72 * 2 + 16);
  const segment = (at: number, name: string, offset: number, size: number) => {
    words(at, 0x19, 72);
    out.set(new TextEncoder().encode(name), at + 8);
    v.setBigUint64(at + 40, BigInt(offset), true);
    v.setBigUint64(at + 48, BigInt(size), true);
  };
  segment(32, "__TEXT", 0, 4096);
  segment(104, "__LINKEDIT", 4096, start + 64 - 4096);
  words(176, 0x1d, 16, start, 64);
  return out;
}

describe("the signature of a Mac executable", () => {
  for (const [name, cpu, page] of [
    ["Apple silicon", 0x0100000c, 16384],
    ["Intel", 0x01000007, 4096],
  ] as const) {
    test(`covers every page of an ${name} one, load commands included`, () => {
      const start = 40_000;
      const signed = signAdHoc(executable(cpu, start), "dev.example");
      const v = new DataView(signed.buffer);
      expect(v.getUint32(start)).toBe(0xfade0cc0);
      expect(v.getUint32(176 + 12, true)).toBe(signed.length - start);
      const directory = start + v.getUint32(start + 16);
      expect(v.getUint32(directory + 12)).toBe(2);
      const hashes = directory + v.getUint32(directory + 16);
      const pages = v.getUint32(directory + 28);
      expect(pages).toBe(Math.ceil(start / page));
      for (let i = 0; i < pages; i++) {
        const want = new Bun.CryptoHasher("sha256")
          .update(signed.subarray(i * page, Math.min((i + 1) * page, start)))
          .digest("hex");
        const at = hashes + i * 32;
        expect(Buffer.from(signed.subarray(at, at + 32)).toString("hex")).toBe(want);
      }
    });
  }

  test("is the same again when a signed file is signed", () => {
    const once = signAdHoc(executable(0x0100000c, 40_000), "dev.example");
    expect(signAdHoc(once, "dev.example")).toEqual(once);
  });

  test("is refused for what isn't an executable", () => {
    expect(() => signAdHoc(new TextEncoder().encode("#!/bin/sh\n".repeat(9)), "x")).toThrow(
      "not a 64-bit Mach-O",
    );
  });
});
