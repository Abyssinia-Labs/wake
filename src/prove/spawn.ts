// Starting what a proof runs: the change's own code, under a sandbox
// (sandbox.ts), with a time limit, its output kept only up to a size, and
// nothing it started left behind (run-groups.ts). It is written down like an
// agent, so the next listener ends it should this one die.
import { finishWithin } from "../proc-end";
import { CannotList, processes } from "../processes";
import { isClosed } from "../run-groups";

/** More than this from one run can't be judged, and isn't kept. */
const MOST = 2 * 1024 * 1024;

export type Ended = {
  code: number;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  /** It printed more than is kept, so `stdout` or `stderr` has only its beginning. */
  cut: boolean;
};

export type Start = (
  cmd: string[],
  o: { cwd: string; env: Record<string, string>; timeoutMs: number; signal?: AbortSignal },
) => Promise<Ended>;

async function upTo(stream: ReadableStream<Uint8Array>): Promise<{ text: string; cut: boolean }> {
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  // Read to its end all the same: a full pipe would stop the program.
  for await (const chunk of stream) {
    if (size < MOST) text += decoder.decode(chunk.subarray(0, MOST - size), { stream: true });
    size += chunk.length;
  }
  return { text, cut: size > MOST };
}

export const start: Start = async (cmd, o) => {
  const listed = (await processes()) !== null;
  // Nothing may be awaited from here to the start.
  const none = { stdout: "", stderr: "", cut: false, timedOut: false };
  if (o.signal?.aborted || isClosed()) return { ...none, code: 143 };
  if (!listed) throw new CannotList();
  const proc = Bun.spawn(cmd, {
    cwd: o.cwd,
    env: o.env,
    detached: true,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const finished = Promise.all([upTo(proc.stdout), upTo(proc.stderr), proc.exited]);
  const { value, timedOut } = await finishWithin(proc, finished, {
    timeoutMs: o.timeoutMs,
    agent: true,
    leaveNothing: true,
    ...(o.signal ? { signal: o.signal } : {}),
  });
  if (!value) return { ...none, code: 137, timedOut };
  const [stdout, stderr, code] = value;
  return {
    code,
    timedOut,
    stdout: stdout.text,
    stderr: stderr.text,
    cut: stdout.cut || stderr.cut,
  };
};
