// What the tests of ending processes share (proc-end.test.ts, run-groups*.test.ts).
/** Whether a process has this number now. */
export const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** The number a script wrote to `file`, once it has. */
export async function pidIn(file: string): Promise<number> {
  for (let i = 0; i < 100; i += 1) {
    const said = Number(
      await Bun.file(file)
        .text()
        .catch(() => ""),
    );
    if (said > 0) return said;
    await Bun.sleep(50);
  }
  throw new Error("nothing started");
}
