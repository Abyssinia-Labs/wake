// What an ordinary run is asked: the app's words, and what Wake knows of the summons.
import { plainText, type Run, type Summons } from "./contract";

/** The app's own prompt, with the facts Wake adds at its foot. */
export function composePrompt(
  run: Run,
  summons: Summons,
  sessionId: string | null,
  followUp?: string,
): string {
  // Cleaned whole: the app's ref and URL reach the terminal in herdr too.
  return plainText(
    [
      run.prompt.trim(),
      "",
      `Summons ${summons.id}: ${summons.kind}, ${summons.target.ref} (${summons.target.url}).`,
      ...(followUp
        ? [
            `This follows up your earlier run on ${summons.target.ref}, ${followUp}: you are in its session and worktree, so what you did and said there is yours to build on.`,
          ]
        : []),
      ...(sessionId ? [`Session ${sessionId}.`] : []),
    ].join("\n"),
  );
}
