import { runningBuild } from "../../lib/version";

// Cloudflare applies public/_headers to the generated static file.
export function GET(): Response {
  return Response.json({ build: runningBuild }, { headers: { "Cache-Control": "no-store" } });
}
