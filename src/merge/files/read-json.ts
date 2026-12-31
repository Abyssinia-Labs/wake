// JSON read as strictly as it is written down, for the files of a dependency
// update. `JSON.parse` won't do: of two equal keys it keeps the last, and Bun
// takes the first. What two readers could take differently is refused here, and
// each value knows its place in the text. Comments aren't read either.

export type Json = { from: number; to: number } & (
  | { kind: "object"; has: ReadonlyMap<string, Json> }
  | { kind: "array"; has: readonly Json[] }
  | { kind: "string"; value: string }
  | { kind: "other"; value: number | boolean | null }
);
export type JsonObject = Extract<Json, { kind: "object" }>;

const SPACE = /[ \t\r\n]*/y;
const STRING = /"(?:[^"\\\p{Cc}]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/uy;
const OTHER = /true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
/** No manifest or lockfile goes near it. */
const DEEPEST = 50;

class Refused extends Error {}

class Reader {
  private at = 0;

  constructor(
    private readonly text: string,
    private readonly mayTrail: boolean,
  ) {}

  whole(): Json {
    const value = this.value(0);
    this.take(SPACE);
    if (this.at !== this.text.length) throw new Refused();
    return value;
  }

  private take(what: RegExp): string | null {
    what.lastIndex = this.at;
    const found = what.exec(this.text)?.[0];
    if (found === undefined) return null;
    this.at += found.length;
    return found;
  }

  /** Whether `sign` comes next, and past it if so. */
  private next(sign: string): boolean {
    this.take(SPACE);
    if (this.text[this.at] !== sign) return false;
    this.at += 1;
    return true;
  }

  private string(): string {
    this.take(SPACE);
    const raw = this.take(STRING);
    if (raw === null) throw new Refused();
    return JSON.parse(raw);
  }

  private value(deep: number): Json {
    if (deep > DEEPEST) throw new Refused();
    this.take(SPACE);
    const from = this.at;
    if (this.next("{")) {
      const has = new Map<string, Json>();
      this.each("}", () => {
        const key = this.string();
        if (has.has(key) || !this.next(":")) throw new Refused();
        has.set(key, this.value(deep + 1));
      });
      return { kind: "object", has, from, to: this.at };
    }
    if (this.next("[")) {
      const has: Json[] = [];
      this.each("]", () => void has.push(this.value(deep + 1)));
      return { kind: "array", has, from, to: this.at };
    }
    if (this.text[this.at] === '"') {
      return { kind: "string", value: this.string(), from, to: this.at };
    }
    const raw = this.take(OTHER);
    if (raw === null) throw new Refused();
    return { kind: "other", value: JSON.parse(raw), from, to: this.at };
  }

  /** What is between the brackets, one after a comma each. */
  private each(end: string, read: () => void): void {
    if (this.next(end)) return;
    for (;;) {
      read();
      if (this.next(end)) return;
      if (!this.next(",")) throw new Refused();
      if (this.mayTrail && this.next(end)) return;
    }
  }
}

/** Null for anything that isn't exactly one object. `trailing`: a comma after the last one is fine, as bun.lock has it. */
export function readObject(text: string, trailing = false): JsonObject | null {
  try {
    const value = new Reader(text, trailing).whole();
    return value.kind === "object" ? value : null;
  } catch (error) {
    if (error instanceof Refused) return null;
    throw error;
  }
}

/** The same value, in whatever order an object has its keys. */
export function same(a: Json | undefined, b: Json | undefined): boolean {
  if (!a || !b) return a === b;
  if (a.kind === "object" && b.kind === "object") {
    return a.has.size === b.has.size && [...a.has].every(([key, one]) => same(one, b.has.get(key)));
  }
  if (a.kind === "array" && b.kind === "array") {
    return a.has.length === b.has.length && a.has.every((one, i) => same(one, b.has[i]));
  }
  return "value" in a && "value" in b && a.value === b.value;
}

export const stringOf = (v: Json | undefined): string | null =>
  v?.kind === "string" ? v.value : null;
