// Signing in on a staging with the account its owner made for it
// (`wakectl staging sign-in`), before a page there is photographed. The rule
// is narrow on purpose: one password field and one e-mail or text field in
// the same form, filled and sent with Enter, and nothing is ever pressed. A
// page that wants more has no signed-in picture. The agent and the app hear
// of the account only that there is one.
import { isRecord } from "../contract";
import type { Account } from "./access";
import type { Chrome } from "./chrome";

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
  /** The page's own session. */
  page: string;
  origin: string;
  account: Account;
  left: () => number;
};
/** Whether the page may send a POST to its own address now: only while it signs in. */
type Sending = { sending: (now: boolean) => void };

async function step(
  chrome: Chrome,
  o: SignInOptions,
  which: Step,
  value: string | null = null,
): Promise<string> {
  try {
    const { frameTree } = await chrome.send("Page.getFrameTree", {}, o.page);
    const frame = isRecord(frameTree) && isRecord(frameTree.frame) ? frameTree.frame : {};
    const world = { frameId: frame.id, worldName: "wake" };
    const made = await chrome.send("Page.createIsolatedWorld", world, o.page);
    const call = {
      functionDeclaration: STEP,
      executionContextId: made.executionContextId,
      arguments: [{ value: o.origin }, { value: which }, { value }],
      returnByValue: true,
    };
    const { result } = await chrome.send("Runtime.callFunctionOn", call, o.page);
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

/** Signs in on the page that is open; why it couldn't, or null. */
export async function signIn(chrome: Chrome, o: SignInOptions & Sending): Promise<string | null> {
  const found = await until(chrome, o, (said) => said === "form", FORM_MS);
  if (found === "elsewhere") return ELSEWHERE;
  if (found !== "form") return NO_FORM;
  const both = [
    ["name", o.account.name],
    ["password", o.account.password],
  ] as const;
  for (const [field, text] of both) {
    if ((await step(chrome, o, field)) !== "focused") return NO_FORM;
    // As a keyboard would, which is what a form's own script listens for.
    await chrome.send("Input.insertText", { text }, o.page);
    if ((await step(chrome, o, field, text)) !== "filled")
      return "its sign-in form can't be filled";
  }
  const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" };
  let after: string;
  o.sending(true);
  try {
    await chrome.send("Input.dispatchKeyEvent", { type: "keyDown", ...enter }, o.page);
    await chrome.send("Input.dispatchKeyEvent", { type: "keyUp", ...enter }, o.page);
    after = await until(chrome, o, (said) => said === "none", DONE_MS);
  } finally {
    o.sending(false);
  }
  if (after === "elsewhere") return "signing in led to another address";
  return after === "none" ? null : "signing in didn't work: the form is still there";
}

/** Whether the page asks for a sign-in after all. */
export async function asksAgain(chrome: Chrome, o: SignInOptions): Promise<boolean> {
  return (await step(chrome, o, "find")) !== "none";
}
