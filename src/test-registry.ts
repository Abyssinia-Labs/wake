// A registry on this machine with a few small packages, and a repository that
// npm and Bun really install from it, for the tests that hold a lockfile's
// readers (merge/files/lockfiles.ts) to what those two do with one.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Needs = Record<string, string>;
/** What there is to install: `zod` comes in several versions, and brings `tiny` along. */
const THERE: Record<string, Record<string, Needs>> = {
  zod: {
    "4.5.3": { tiny: "^1.0.0", other: "npm:hono@4.0.9" },
    "4.5.4": { tiny: "^1.0.0", other: "npm:hono@4.0.9" },
    "4.6.7": { tiny: "^2.0.0", other: "npm:hono@4.0.9" },
  },
  hono: { "4.0.9": {}, "4.1.0": {} },
  tiny: { "1.0.0": {}, "2.0.0": {} },
};
const NPM = "https://registry.npmjs.org";

const run = async (args: string[], cwd: string, env = {}) => {
  const done = Bun.spawn(args, {
    ...{ cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 20_000 },
    env: { PATH: process.env.PATH, HOME: cwd, ...env },
  });
  const [code, out, err] = await Promise.all([
    done.exited,
    new Response(done.stdout).text(),
    new Response(done.stderr).text(),
  ]);
  return { code, says: out + err };
};

export type Tool = "bun" | "npm";
export const LOCKFILE: Record<Tool, string> = { bun: "bun.lock", npm: "package-lock.json" };

export async function registry() {
  const home = mkdtempSync(join(tmpdir(), "wake-registry-"));
  const files = new Map<string, Uint8Array>();
  const about = new Map<string, Record<string, unknown>>();
  /** The last `zod` that is out: a repository is installed as it was before that one's update. */
  let newest = "";
  const listed = (name: string, last?: string) => {
    const all = Object.entries(about.get(name) ?? {}).filter(([one]) => !last || one <= last);
    const latest = all.at(-1)?.[0];
    return latest && { name, "dist-tags": { latest }, versions: Object.fromEntries(all) };
  };
  const server = Bun.serve({
    port: 0,
    fetch: ({ url }) => {
      const path = decodeURIComponent(new URL(url).pathname.slice(1));
      const file = files.get(path);
      if (file) return new Response(file);
      const its = path === "zod" ? listed(path, newest) : listed(path);
      return its ? Response.json(its) : new Response("{}", { status: 404 });
    },
  });
  const origin = `http://localhost:${server.port}`;
  for (const [name, all] of Object.entries(THERE)) {
    const versions: Record<string, unknown> = {};
    for (const [version, dependencies] of Object.entries(all)) {
      const at = join(home, `${name}-${version}`);
      const manifest = { name, version, dependencies };
      mkdirSync(join(at, "package"), { recursive: true });
      writeFileSync(join(at, "package", "package.json"), JSON.stringify(manifest));
      const path = `${name}/-/${name}-${version}.tgz`;
      const made = await run(["tar", "-czf", "out.tgz", "package"], at);
      if (made.code !== 0) throw new Error(made.says);
      const file = new Uint8Array(readFileSync(join(at, "out.tgz")));
      files.set(path, file);
      const integrity = `sha512-${new Bun.CryptoHasher("sha512").update(file).digest("base64")}`;
      versions[version] = { ...manifest, dist: { tarball: `${origin}/${path}`, integrity } };
    }
    about.set(name, versions);
  }

  /** An app and its package `ui`, both on this `zod`, installed with that lockfile, or with none. */
  const install = async (tool: Tool, zod: string, lockfile?: string) => {
    newest = zod;
    const at = mkdtempSync(join(home, "app-"));
    const put = (path: string, what: string) => writeFileSync(join(at, path), what);
    mkdirSync(join(at, "packages/ui"), { recursive: true });
    const dependencies = { zod: `^${zod}`, hono: "4.1.0" };
    const app = { name: "widgets", version: "1.0.0", private: true, workspaces: ["packages/*"] };
    put("package.json", JSON.stringify({ ...app, dependencies }));
    const ui = { name: "ui", version: "1.0.0", dependencies: { zod: `^${zod}` } };
    put("packages/ui/package.json", JSON.stringify(ui));
    put("bunfig.toml", `[install]\nregistry = "${origin}/"\ncache = false\n`);
    const file = LOCKFILE[tool];
    // "" is npm's own registry to Bun, whatever its settings say: this one stands in for it.
    const here = lockfile?.replaceAll(
      /\[\s*"([a-z]+)@([\d.]+)",\s*""/g,
      (_, name, version) => `["${name}@${version}", "${origin}/${name}/-/${name}-${version}.tgz"`,
    );
    if (here !== undefined) put(file, here);
    const frozen = lockfile === undefined ? [] : ["--frozen-lockfile"];
    const args =
      tool === "bun"
        ? [process.execPath, "install", "--ignore-scripts", ...frozen]
        : [
            ...["npm", lockfile === undefined ? "install" : "ci", "--registry", origin],
            // A wrong hash isn't tried for minutes.
            ...["--no-audit", "--no-fund", "--fetch-retries=0"],
          ];
    const { code, says } = await run(args, at);
    /** The version that the app, or its package, gets when it asks for `name`. */
    const gets = (folder: "" | "packages/ui", name: string): string | null => {
      const from = folder === "" ? [""] : [folder, ""];
      const found = from
        .map((one) => join(at, one, "node_modules", name, "package.json"))
        .find((path) => existsSync(path));
      if (!found) return null;
      const its = JSON.parse(readFileSync(found, "utf8"));
      return `${its.name}@${its.version}`;
    };
    const written = existsSync(join(at, file)) ? readFileSync(join(at, file), "utf8") : "";
    // As both write it for npm's own registry: Bun leaves the address out, and npm says it.
    const own = tool === "bun" ? written.replaceAll(/"http:[^"]*"/g, '""') : written;
    return { code, says, gets, lockfile: own.replaceAll(origin, NPM) };
  };
  const close = async (): Promise<void> => {
    await server.stop(true);
    rmSync(home, { recursive: true, force: true });
  };
  /** What it says of one version. */
  const published = (name: string, version: string): unknown => about.get(name)?.[version];
  return { install, close, origin, published };
}
