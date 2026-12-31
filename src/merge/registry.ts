// What npm's registry says of the packages an update brings, for whether its
// lockfile tells the truth of them (files/published.ts). One request for each
// version, to that one address, with nothing of this machine in it.
import { messageOf } from "../log";
import { type Claim, isAsPublished, Unreadable } from "./files/published";
import { NoAnswer } from "./gh";

/** What is published under that name and version, or null when nothing is. Throws NoAnswer when it can't be told. */
export type Registry = (name: string, version: string) => Promise<{ published: unknown } | null>;

const HOST = "https://registry.npmjs.org";
/** The largest one in the lockfiles this was tried with has 140 KB. */
const MOST_BYTES = 4_000_000;
const ONE_MS = 15_000;
const ALL_MS = 120_000;
const AT_ONCE = 12;
/** More packages than any update that a machine should look through. */
const MOST = 3000;
/** Packages already found true, so that trying again goes on where it stopped. */
const KEEP = 10_000;

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

async function textOf(answer: Response): Promise<string> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of answer.body ?? []) {
    size += part.byteLength;
    if (size > MOST_BYTES) throw new Error("its answer is too large");
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}

export function npmRegistry(ask: Fetch = fetch, ms = ONE_MS): Registry {
  return async (name, version) => {
    const url = `${HOST}/${encodeURIComponent(name)}/${encodeURIComponent(version)}`;
    try {
      const answer = await ask(url, {
        // Followed nowhere: only this address says what is published.
        redirect: "manual",
        signal: AbortSignal.timeout(ms),
        headers: { accept: "application/json" },
      });
      if (answer.status === 404) return null;
      if (answer.status !== 200) throw new Error(`HTTP ${answer.status}`);
      return { published: JSON.parse(await textOf(answer)) };
    } catch (error) {
      throw new NoAnswer(
        `npm's registry didn't say what ${name}@${version} is: ${messageOf(error)}`,
      );
    }
  };
}

/** Whether all that lockfiles say of these packages is what is published. */
export class Published {
  private readonly found = new Set<string>();

  constructor(
    private readonly registry: Registry,
    private readonly ms = ALL_MS,
  ) {}

  /** Throws NoAnswer when that can't be told of one, unless another one isn't. */
  async areTrue(claims: readonly Claim[]): Promise<boolean> {
    if (claims.length > MOST) return false;
    const left = claims.filter((one) => !this.found.has(JSON.stringify(one)));
    const until = Date.now() + this.ms;
    let isFalse = false;
    let unknown: unknown = null;
    const work = async (): Promise<void> => {
      for (let one = left.pop(); one && !isFalse && unknown === null; one = left.pop()) {
        try {
          if (Date.now() > until) throw new NoAnswer("npm's registry took too long");
          if (await this.isTrue(one)) this.keep(one);
          else isFalse = true;
        } catch (error) {
          unknown = error;
        }
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, work));
    if (isFalse) return false;
    if (unknown !== null) throw unknown;
    return true;
  }

  private async isTrue(claim: Claim): Promise<boolean> {
    const found = await this.registry(claim.name, claim.version);
    if (!found) return false;
    try {
      return isAsPublished(claim, found.published);
    } catch (error) {
      if (!(error instanceof Unreadable)) throw error;
      throw new NoAnswer(
        `Wake can't read what npm's registry says of ${claim.name}@${claim.version}`,
      );
    }
  }

  private keep(claim: Claim): void {
    if (this.found.size >= KEEP) this.found.clear();
    this.found.add(JSON.stringify(claim));
  }
}
