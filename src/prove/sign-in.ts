// Signing in on a staging with the account its owner made for it
// (`wakectl staging sign-in`), before a page there is photographed. The rule
// is narrow on purpose: one password field and one e-mail or text field in
// the same form, filled and sent with Enter, and nothing is ever pressed. A
// page that wants more has no signed-in picture. In is only who sees what its
// owner said a signed-in page shows: a form that is gone can also be a
// question for a code, or an error. The agent and the app hear of the
// account only that there is one.
import { isRecord } from "../contract";
import type { Account } from "./accounts";
import type { Chrome } from "./chrome";
import { type Frames, read } from "./page-text";

const FORM_MS = 20_000;
const DONE_MS = 20_000;
const LOOK_MS = 300;
/** A form drawn before its script is there would send the password in the address. */
const STILL = 4;

const NO_FORM =
  "its sign-in page shows no form with one password field and one e-mail or text field";
const ELSEWHERE = "its sign-in page leads to another address";

/**
 * Runs in a world of Wake's own, so no script of the page sees what it is
 * given or can change what it does. Everything is looked up anew each time.
 */
const STEP = `function (origin, step, value) {
  if (location.origin !== origin) return "elsewhere";
  const seen = (one) => !one.disabled && !one.readOnly && one.getClientRects().length > 0 &&
    one.checkVisibility({ checkVisibilityCSS: true, opacityProperty: true });
  const all = [...document.querySelectorAll("input")].filter(seen);
  const passwords = all.filter((one) => one.type === "password");
  if (passwords.length === 0) return "none";
  const [password] = passwords;
  const names = all.filter((one) => /^(email|text)$/.test(one.type) && one.form === password.form);
  if (passwords.length > 1 || names.length !== 1) return "other";
  const to = password.form ? password.form.getAttribute("action") : null;
  if (to && new URL(to, location.href).origin !== origin) return "elsewhere";
  const field = step === "password" ? password : names[0];
  if (step === "find") return "form";
  if (value !== null) return field.value === value ? "filled" : "other";
  field.focus();
  field.select();
  return document.activeElement === field ? "focused" : "other";
}`;

type Step = "find" | "name" | "password";
export type SignInOptions = {
  frames: Frames;
  origin: string;
  account: Account;
  left: () => number;
};
type How = {
  /** What a page shows once somebody is signed in, and none before. */
  shows: string;
  /** Until when the page may send a POST to its own address: only while it signs in. */
  sending: (until: number) => void;
  /** Told before the account is sent, and once it got in: whatever ends it in between was a try that failed. */
  trying?: ((now: boolean) => void) | undefined;
};
export type NotIn = { none: string };

async function step(
  chrome: Chrome,
  o: SignInOptions,
  which: Step,
  value: string | null = null,
): Promise<string> {
  const { page } = o.frames;
  try {
    const { frameTree } = await chrome.send("Page.getFrameTree", {}, page);
    const frame = isRecord(frameTree) && isRecord(frameTree.frame) ? frameTree.frame : {};
    const world = { frameId: frame.id, worldName: "wake" };
    const made = await chrome.send("Page.createIsolatedWorld", world, page);
    const call = {
      functionDeclaration: STEP,
      executionContextId: made.executionContextId,
      arguments: [{ value: o.origin }, { value: which }, { value }],
      returnByValue: true,
    };
    const { result } = await chrome.send("Runtime.callFunctionOn", call, page);
    return isRecord(result) && typeof result.value === "string" ? result.value : "gone";
  } catch {
    // Between two pages there is nothing to ask.
    return "gone";
  }
}

/** Waits until `step` has said one of `wanted` a few times in a row; what it said last otherwise. */
async function until(
  chrome: Chrome,
  o: SignInOptions,
  wanted: (said: string) => boolean,
  ms: number,
): Promise<string> {
  const end = Date.now() + Math.min(ms, o.left());
  let said = "gone";
  for (let still = 0; Date.now() < end; await Bun.sleep(LOOK_MS)) {
    said = await step(chrome, o, "find");
    still = wanted(said) ? still + 1 : 0;
    if (still >= STILL) return said;
  }
  return wanted(said) ? "gone" : said;
}

const plainly = (one: string): string => one.replace(/\s+/g, " ").trim().toLowerCase();
/** Whether one of a page's lines has the owner's text, in whatever case it is drawn. */
export const hasText = (lines: readonly string[], shows: string): boolean =>
  lines.some((line) => plainly(line).includes(plainly(shows)));

/** The same of the page as it is now; null while it can't be read. */
async function showing(chrome: Chrome, o: SignInOptions, shows: string): Promise<boolean | null> {
  // Between two pages there is nothing to read.
  const now = await read(chrome, o.frames).catch(() => null);
  if (!now || "none" in now) return null;
  return hasText(now.lines, shows);
}

/** Waits until `end` for a page of the address that shows it and has no sign-in form; why there is none, or null. */
async function isIn(
  chrome: Chrome,
  o: SignInOptions,
  shows: string,
  end: number,
): Promise<string | null> {
  let form = "gone";
  for (; Date.now() < end; await Bun.sleep(LOOK_MS)) {
    form = await step(chrome, o, "find");
    if (form === "none" && (await showing(chrome, o, shows))) return null;
  }
  if (form === "elsewhere") return "signing in led to another address";
  if (form === "form") return "signing in didn't work: the form is still there";
  return "after signing in no page showed the text its owner said a signed-in page shows";
}

/** Signs in on the page that is open; why it couldn't, or null. */
export async function signIn(chrome: Chrome, o: SignInOptions & How): Promise<NotIn | null> {
  const found = await until(chrome, o, (said) => said === "form", FORM_MS);
  if (found === "elsewhere") return { none: ELSEWHERE };
  if (found !== "form") return { none: NO_FORM };
  const before = await showing(chrome, o, o.shows);
  if (before === null) return { none: "its sign-in page can't be read" };
  // It would say nothing afterwards.
  if (before) {
    return { none: "its sign-in page already shows the text that only a signed-in page should" };
  }
  const both = [
    ["name", o.account.name],
    ["password", o.account.password],
  ] as const;
  for (const [field, text] of both) {
    if ((await step(chrome, o, field)) !== "focused") return { none: NO_FORM };
    // As a keyboard would, which is what a form's own script listens for.
    await chrome.send("Input.insertText", { text }, o.frames.page);
    if ((await step(chrome, o, field, text)) !== "filled") {
      return { none: "its sign-in form can't be filled" };
    }
  }
  const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" };
  try {
    o.trying?.(true);
  } catch {
    return { none: "Wake can't write down that it tries its account" };
  }
  let not: string | null;
  // Set before it is sent: a page that holds up the key it is sent with gets no more time for it.
  const end = Date.now() + Math.min(DONE_MS, o.left());
  o.sending(end);
  try {
    await chrome.send("Input.dispatchKeyEvent", { type: "keyDown", ...enter }, o.frames.page);
    await chrome.send("Input.dispatchKeyEvent", { type: "keyUp", ...enter }, o.frames.page);
    not = await isIn(chrome, o, o.shows, end);
  } finally {
    o.sending(0);
  }
  if (not !== null) return { none: not };
  o.trying?.(false);
  return null;
}

/** Whether the page asks for a sign-in after all. */
export async function asksAgain(chrome: Chrome, o: SignInOptions): Promise<boolean> {
  return (await step(chrome, o, "find")) !== "none";
}
