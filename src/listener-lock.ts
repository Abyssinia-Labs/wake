// One listener for each set of Wake's own files. Two would each count runs
// in their own memory, so twice as many would go at once, and each would
// tidy away worktrees the other is working in. The lock is the system's
// (lock.ts), so one that crashed holds nothing; the number beside it only
// says who to look for.
import { readFileSync, writeFileSync } from "node:fs";
import type { Paths } from "./config";
import { type Held, hold } from "./lock";

const holderFile = (lock: string): string => `${lock}.pid`;

function holder(lock: string): number | null {
  try {
    const pid = Number(readFileSync(holderFile(lock), "utf8"));
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** Makes this process the listener, until it ends; throws with who is one already. */
export function becomeListener(p: Pick<Paths, "listener">): Held {
  const lock = hold(p.listener);
  if (!lock) {
    const pid = holder(p.listener);
    throw new Error(
      `Wake is listening already${pid ? `, as process ${pid}` : ""}, and one listener at a time is enough. wakectl status shows it.`,
    );
  }
  writeFileSync(holderFile(p.listener), String(process.pid), { mode: 0o600 });
  return lock;
}
