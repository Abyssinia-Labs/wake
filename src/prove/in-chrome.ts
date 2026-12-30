// One Chrome for one look at a staging, gone again whatever became of it.
import { messageOf } from "../log";
import { soon } from "../proc-end";
import { type Chrome, startChrome } from "./chrome";

export type InChrome = {
  program: string;
  proxy: string;
  signal?: AbortSignal | undefined;
  /** What a test needs of it beside Wake's own. */
  flags?: readonly string[] | undefined;
  /** How long `work` may take, and what is said when it doesn't end by then. */
  left: () => number;
  say?: (line: string) => void;
};

const CLOSE_MS = 10_000;

export async function inChrome<T, U>(
  { program, proxy, signal, flags, left, say }: InChrome,
  late: U,
  work: (chrome: Chrome) => Promise<T>,
): Promise<T | U> {
  const chrome = await startChrome(program, {
    proxy,
    ...(signal ? { signal } : {}),
    ...(flags ? { flags } : {}),
  });
  try {
    return await soon(work(chrome), left(), late, signal);
  } finally {
    await soon(chrome.close(), CLOSE_MS, undefined).catch((error: unknown) =>
      say?.(`Chrome's folder is left behind: ${messageOf(error)}`),
    );
  }
}
