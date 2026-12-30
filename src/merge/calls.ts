// `wake:toMerge` and `wake:merged` over each transport, both optional: an
// app without them lists nothing, and Wake merges nothing for it. A place
// is asked only while its machine's owner allows a merge (merges.ts).
import { ConvexHttpClient } from "convex/browser";
import { asKept, type MergeOutcome, mergedRef, type Named, toMergeRef } from "../contract-merge";
import type { AppClient } from "../place";

export type MergeCalls = {
  /**
   * Hears the list as the app sends it, each time it changes, until the
   * answer is called. `onNone` says that there is no list now, so what came
   * before counts no more: `missing` when the app doesn't serve one.
   */
  watch(onList: (value: unknown) => void, onNone: (missing: boolean) => void): () => void;
  /** The list as the app has it at this moment, never one from before; rejects when no answer comes. */
  list(): Promise<unknown>;
  /** Whether the app kept it; null when no answer came. */
  tell(fix: Named, outcome: MergeOutcome): Promise<boolean | null>;
};

/** How long the app has for one of these calls. */
export const CALL_MS = 15_000;

/** A Convex deployment asked by requests of their own. */
export type Direct = Pick<ConvexHttpClient, "query" | "mutation">;

/**
 * Convex's client over HTTP. The one that subscribes answers a query from
 * what it was sent last, and holds a call back until it is connected again,
 * hours later if need be: neither will do right before a merge.
 */
export const directly = (url: string): Direct =>
  new ConvexHttpClient(url, {
    logger: false,
    fetch: ((input: string | URL | Request, init?: RequestInit) =>
      fetch(input, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(CALL_MS),
      })) as typeof fetch,
  });

const named = ({ id, pull, head }: Named): Named => ({ id, pull, head });

/** `refused` tells the place that its key opens nothing now, and answers whether that was it. */
export function convexMerges(
  client: Pick<AppClient, "onUpdate">,
  direct: () => Direct,
  key: string,
  refused: (error: unknown) => boolean,
): MergeCalls {
  return {
    watch: (onList, onNone) => {
      const stop = client.onUpdate(toMergeRef, { key }, onList, (error) => {
        // A production deployment says only "Server Error" for a function it lacks.
        onNone(!refused(error));
      });
      return () => stop();
    },
    list: async () => {
      try {
        return await direct().query(toMergeRef, { key });
      } catch (error) {
        refused(error);
        throw error;
      }
    },
    tell: async (fix, outcome) => {
      try {
        const args = { key, ...named(fix), outcome };
        return asKept(await direct().mutation(mergedRef, args, { skipQueue: true }));
      } catch (error) {
        refused(error);
        return null;
      }
    },
  };
}

const ASK_MS = 60_000;
/** An app that answered 404 may serve it after its next deploy. */
const MISSING_MS = 60 * 60_000;

export type HttpCalls = {
  /** `GET` the path under wake/v1, or `POST` the body to it; a 401 has forgotten the place already. */
  call: (path: string, body?: unknown, stop?: AbortSignal) => Promise<Response>;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  closed: AbortSignal;
};

export function httpMerges({ call, sleep, closed }: HttpCalls): MergeCalls {
  const ask = async (
    stop: AbortSignal,
    onList: (v: unknown) => void,
    onNone: (missing: boolean) => void,
  ) => {
    while (!stop.aborted) {
      let wait = ASK_MS;
      try {
        const res = await call("merges");
        if (stop.aborted) return;
        if (res.ok) onList(await res.json());
        else onNone(res.status === 404);
        if (res.status === 404) wait = MISSING_MS;
      } catch {
        // Not reached, or no JSON: asked again in a minute, and nothing is merged until then.
        if (!stop.aborted) onNone(false);
      }
      await sleep(wait, stop);
    }
  };
  return {
    watch: (onList, onNone) => {
      const mine = new AbortController();
      void ask(AbortSignal.any([mine.signal, closed]), onList, onNone);
      return () => mine.abort();
    },
    list: async () => {
      // An address nobody has asked before: a cache on the way can't have its answer.
      const path = `merges?fresh=${crypto.randomUUID()}`;
      const res = await call(path, undefined, AbortSignal.timeout(CALL_MS));
      if (!res.ok) throw new Error(`the app answered ${res.status}`);
      if (Number(res.headers.get("age") ?? 0) !== 0)
        throw new Error("a cache answered for the app");
      return await res.json();
    },
    tell: async (fix, outcome) => {
      try {
        const body = { ...named(fix), outcome };
        const res = await call("merged", body, AbortSignal.timeout(CALL_MS));
        return res.ok ? asKept(await res.json()) : null;
      } catch {
        return null;
      }
    },
  };
}
