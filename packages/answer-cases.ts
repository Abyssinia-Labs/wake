// What a check's finish may say, and what each app must make of it: the one
// list both packages are held to (their incidents.test.ts), so that Convex
// and HTTP never read the same answer differently. The spec's "Incidents".

/** Each answer about `commit`, sent with `done`, and the state its summons ends in. */
export function answerCases(
  commit: string,
  other: string,
): readonly (readonly [reason: string | undefined, state: "done" | "failed"])[] {
  const yes = `yes ${commit} evidence=none: fine`;
  return [
    [`yes ${commit} evidence=none: The test is "saves".`, "done"],
    [`no ${commit} evidence=none: it breaks login`, "done"],
    [`yes ${other} evidence=none: fine`, "failed"],
    [`unsure ${commit} evidence=none: no idea`, "failed"],
    [`It said: ${yes}`, "failed"],
    // It says what it rests on, and nothing else is known yet.
    [`yes ${commit}: fine`, "failed"],
    [`yes ${commit} evidence=proved: fine`, "failed"],
    // One line, with a reason in it, and all of it an answer.
    [`${yes}\nno ${commit} evidence=none: broken`, "failed"],
    [`${yes}\u2028no`, "failed"],
    [`yes ${commit} evidence=none: `, "failed"],
    [`yes ${commit} evidence=none:   `, "failed"],
    [`yes ${commit} evidence=none: \u200b`, "failed"],
    // Matched as it was sent, with nothing taken out of it first, at its ends neither.
    [`\u200b${yes}`, "failed"],
    [`yes ${commit} evi\u200bdence=none: fine`, "failed"],
    [`yes ${commit} evidence=none: fi\u200bne`, "failed"],
    [` ${yes}`, "failed"],
    [`\t${yes}`, "failed"],
    [`\n${yes}`, "failed"],
    [`\ufeff${yes}`, "failed"],
    [`${yes}\n`, "failed"],
    [`${yes}\r\n`, "failed"],
    [`${yes}\ufeff`, "failed"],
    ["", "failed"],
    [" ", "failed"],
    [undefined, "failed"],
  ];
}
