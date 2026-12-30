import { readFile } from "node:fs/promises";

/** Whether a file system error says there is nothing there, rather than that Wake can't look. */
export function isAbsent(error: unknown): boolean {
  return (
    error instanceof Error && "code" in error && ["ENOENT", "ENOTDIR"].includes(`${error.code}`)
  );
}

/** A file's contents, or null when there is none. One that can't be read is an error, never none. */
export async function fileIfAny(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path);
  } catch (error) {
    if (isAbsent(error)) return null;
    throw error;
  }
}
