// What the apps list to be merged, as last heard, from each place whose owner
// lets Wake merge anything of it (merges.ts).
import type { Config } from "../config";
import { mergesAny } from "../consent";
import { asLiveFixes, type LiveFix } from "../contract-merge";
import { messageOf } from "../log";
import type { MergeCalls } from "./calls";
import { fixKey, has, nameOf } from "./named";

export type MergePlace = { merges: MergeCalls };

/** `isHeard`: what is in `fixes` is what the app lists, not nothing yet. */
export type Watched = {
  domain: string;
  merges: MergeCalls;
  stop: () => void;
  fixes: LiveFix[];
  isHeard: boolean;
};

export class Lists {
  private readonly watched = new Map<string, Watched>();
  /** Every place whose owner allows a merge, also while it can't be reached. */
  private allowed: string[] = [];

  constructor(
    private readonly o: {
      /** Says a line once about something. */
      once: (about: string, line: string) => void;
      /** After a list came in. */
      heard: (domain: string) => void;
    },
  ) {}

  /** Asks the places whose owner allows a merge, and no others. */
  look(config: Config, live: ReadonlyMap<string, MergePlace>): void {
    this.allowed = Object.keys(config.apps).filter((key) =>
      mergesAny(config, config.apps[key]?.domain ?? ""),
    );
    for (const [key, one] of this.watched) {
      if (mergesAny(config, one.domain) && live.get(key)?.merges === one.merges && config.apps[key])
        continue;
      one.stop();
      this.watched.delete(key);
    }
    for (const [key, { merges }] of live) {
      const domain = config.apps[key]?.domain;
      if (!domain || this.watched.has(key) || !mergesAny(config, domain)) continue;
      const one: Watched = { domain, merges, stop: () => {}, fixes: [], isHeard: false };
      this.watched.set(key, one);
      one.stop = merges.watch(
        (value) => this.take(one, value),
        (missing) => {
          Object.assign(one, { fixes: [], isHeard: false });
          if (!missing) return;
          this.o.once(domain, `${domain} doesn't say which fixes are live, so Wake merges none.`);
        },
      );
    }
  }

  private take(one: Watched, value: unknown): void {
    try {
      const { fixes, rejected } = asLiveFixes(value);
      if (rejected > 0) {
        this.o.once(
          `${one.domain} rejected`,
          `${one.domain} listed ${rejected} fix${rejected === 1 ? "" : "es"} to merge that Wake cannot read; update Wake?`,
        );
      }
      Object.assign(one, { fixes, isHeard: rejected === 0 });
      this.o.heard(one.domain);
    } catch (error) {
      Object.assign(one, { fixes: [], isHeard: false });
      this.o.once(`${one.domain} list`, messageOf(error));
    }
  }

  all(): Watched[] {
    return [...this.watched.values()];
  }

  /** By `fixKey`. */
  keys(): Set<string> {
    return new Set(this.all().flatMap((one) => one.fixes.map((fix) => fixKey(one.domain, fix))));
  }

  /** Whether the list last heard there has this very fix. */
  has(one: Watched, fix: LiveFix): boolean {
    return this.all().includes(one) && has(one.fixes, fix);
  }

  /** Whether a pull request (`owner/name#12`) is listed, or may be where the list hasn't come in. */
  mayList(pull: string): boolean {
    if (this.allowed.some((key) => !this.watched.get(key)?.isHeard)) return true;
    return this.all().some((one) => one.fixes.some((fix) => nameOf(fix) === pull));
  }
}
