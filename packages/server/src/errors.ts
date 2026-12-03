// What the server half refuses, by a code the HTTP routes map to the spec's
// answers (`UNPAIRED` is 401 unpaired, `NOT_IN_PLAN` 402 not-in-plan,
// `AGENT_UNAVAILABLE` 403 agent_unavailable, `RATE_LIMITED` 429
// rate_limited) and a host can branch on.

export type WakeErrorCode =
  | "UNPAIRED"
  | "CODE_INVALID"
  | "AGENT_UNAVAILABLE"
  | "RATE_LIMITED"
  | "INVALID_SUMMONS"
  | "INVALID_BODY"
  | "NOT_IN_PLAN";

export class WakeError extends Error {
  constructor(
    readonly code: WakeErrorCode,
    readonly detail?: string,
    /** For `RATE_LIMITED`: seconds until the window that refused ends. */
    readonly retryAfter?: number,
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "WakeError";
  }
}
