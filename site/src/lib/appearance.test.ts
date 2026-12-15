import { expect, test } from "bun:test";
import { appearance, palette } from "./appearance";

test("system uses the current device appearance", () => {
  for (const saved of [null, "", "auto", "unexpected"]) {
    expect(palette(appearance(saved), true)).toBe("light");
    expect(palette(appearance(saved), false)).toBe("dark");
  }
});

test("a saved appearance wins even when the device changes", () => {
  for (const saved of ["light", "dark"]) {
    expect(palette(appearance(saved), true)).toBe(saved);
    expect(palette(appearance(saved), false)).toBe(saved);
  }
});
