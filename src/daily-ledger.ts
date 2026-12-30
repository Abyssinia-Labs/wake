// The day's run counts (scheduler.ts), kept so a restart or an update
// doesn't reset them (the PR 68 review, C8).
import { readFileSync, writeFileSync } from "node:fs";
import { messageOf } from "./log";
import type { SchedulerOptions } from "./scheduler";

/** The day's count in a file of Wake's own, written whole each time. */
export function dailyLedger(
  file: string,
  note: (line: string) => void = () => {},
): NonNullable<SchedulerOptions["ledger"]> {
  let failing = false;
  return {
    load: () => {
      try {
        const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
        return typeof raw === "object" && raw !== null ? (raw as Record<string, number[]>) : {};
      } catch {
        return {};
      }
    },
    save: (day) => {
      try {
        writeFileSync(file, JSON.stringify(day), { mode: 0o600 });
        failing = false;
      } catch (error) {
        // Said once until it works again: a restart would forget today's count (the PR 68 review).
        if (!failing) note(`Could not keep the day's run count in ${file}: ${messageOf(error)}`);
        failing = true;
      }
    },
  };
}
