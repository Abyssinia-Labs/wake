// `wake:toMerge` and `wake:merged` over each transport, both optional: an
// app without them lists nothing, and Wake merges nothing for it. A place
// is asked only while its machine's owner allows a merge (merges.ts).

import { asKept, type MergeOutcome, mergedRef, toMergeRef } from "../contract-merge";
import type { AppClient } from "../place";

export type MergeCalls = {
  /** Hears the list as the app sends it, each time it changes, until the answer is called. */
  watch(onList: (value: unknown) => void, onMissing: () => void): () => void;
  /** Whether the app kept it; null when it couldn't be reached. */
  tell(id: string, outcome: MergeOutcome): Promise<boolean | null>;
};

/** `refused` tells the place that its key opens nothing now, and answers whether that was it. */
export function convexMerges(
  client: Pick<AppClient, "onUpdate" | "mutation">,
  key: string,
  refused: (error: unknown) => boolean,
): MergeCalls {
  return {
    watch: (onList, onMissing) => {
      const stop = client.onUpdate(toMergeRef, { key }, onList, (error) => {
        // A production deployment says only "Server Error" for a function it lacks.
        if (!refused(error)) onMissing();
      });
      return () => stop();
    },
    tell: async (id, outcome) => {
      try {
        return asKept(await client.mutation(mergedRef, { key, id, outcome }));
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
  call: (path: string, body?: unknown) => Promise<Response>;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  closed: AbortSignal;
};

export function httpMerges({ call, sleep, closed }: HttpCalls): MergeCalls {
  const ask = async (stop: AbortSignal, onList: (v: unknown) => void, onMissing: () => void) => {
    while (!stop.aborted) {
      let wait = ASK_MS;
      try {
        const res = await call("merges");
        if (stop.aborted) return;
        if (res.ok) onList(await res.json());
        if (res.status === 404) {
          onMissing();
          wait = MISSING_MS;
        }
      } catch {
        // Not reached this time: asked again in a minute.
      }
      await sleep(wait, stop);
    }
  };
  return {
    watch: (onList, onMissing) => {
      const mine = new AbortController();
      void ask(AbortSignal.any([mine.signal, closed]), onList, onMissing);
      return () => mine.abort();
    },
    tell: async (id, outcome) => {
      try {
        const res = await call("merged", { id, outcome });
        return res.ok ? asKept(await res.json()) : null;
      } catch {
        return null;
      }
    },
  };
}
