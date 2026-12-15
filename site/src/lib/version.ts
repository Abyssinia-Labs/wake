declare const __BUILD_ID__: string;

export const runningBuild = typeof __BUILD_ID__ === "string" ? __BUILD_ID__ : "dev";

// The static endpoint and page are built together. Offline responses and
// proxy error pages must never interrupt someone working through a guide.
export function newerBuild(running: string, answer: unknown): string | null {
  if (running === "dev" || typeof answer !== "object" || !answer || !("build" in answer))
    return null;
  const id = answer.build;
  if (typeof id !== "string" || !/^[a-f0-9]{7,40}-\d{13}$/.test(id)) return null;
  return id === running ? null : id;
}
