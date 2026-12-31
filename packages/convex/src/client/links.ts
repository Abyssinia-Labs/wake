// What a host says about itself, and shows to a person who pairs: plain text.

/** The discovery document, for `GET https://<domain>/.well-known/wake`. */
export function discovery(o: { convexUrl: string; httpBase: string }): {
  version: "wake/v1";
  convexUrl: string;
  httpBase: string;
} {
  return { version: "wake/v1", convexUrl: o.convexUrl, httpBase: o.httpBase };
}

/** What the agent tells its person to run. */
export function pairCommand(domain: string, code: string): string {
  return `wakectl pair ${domain} ${code}`;
}

/** What the host shows beside a watch code, as text and as a QR code, so a device takes it untyped. */
export function watchLink(domain: string, code: string): string {
  return `wake://watch?domain=${encodeURIComponent(domain)}&code=${encodeURIComponent(code)}`;
}
