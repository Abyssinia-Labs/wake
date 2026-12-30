// What a page shows, before a picture of it may leave this machine. Pixels
// can't be scrubbed, so each field with something typed in it and each text
// with the account's e-mail is emptied first, and then the text the page is laid out with is read again,
// frames and shadow roots included. What can't be read for certain is a
// reason for no picture, as anything is that the scrubber would hide.
import { isRecord } from "../contract";
import type { Chrome } from "./chrome";

type Fields = Record<string, unknown>;
const list = (v: unknown): Fields[] => (Array.isArray(v) ? v.filter(isRecord) : []);
const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** A document Chrome keeps in a process of its own is a session of its own. */
export type Frames = {
  /** The page's session. */
  page: string;
  /** Each such frame's, by its id. */
  apart: ReadonlyMap<string, string>;
};

/**
 * Fields nobody types in. What one of them is set to stays, since that is
 * often the very thing a fix is about; its words are read as any text is.
 */
const PLAIN = /^(?:button|submit|reset|image|checkbox|radio|hidden|color|range)$/;

type Found = {
  /** To be emptied, by the frame each is in. */
  empty: { frame: string; node: number }[];
  /** Frames that are in a process of their own. */
  apart: string[];
  /** Something in the page that nothing here can look into. */
  closed: string | null;
  /** What Chrome draws by itself, which isn't in the layout it tells: labels of buttons, placeholders, choices. */
  drawn: string[];
};
const nothing = (): Found => ({ empty: [], apart: [], closed: null, drawn: [] });

/** What is in these is never on the page as text, and a style without its text is another page. */
const UNSEEN = /^(?:STYLE|SCRIPT|NOSCRIPT|TEMPLATE|TITLE|HEAD)$/;

function attribute(node: Fields, name: string): string | undefined {
  const all = Array.isArray(node.attributes) ? node.attributes : [];
  for (let i = 0; i < all.length; i += 2) if (all[i] === name) return text(all[i + 1]);
  return undefined;
}

function isField(node: Fields, name: string): boolean {
  if (name === "TEXTAREA") return true;
  if (name === "INPUT") return !PLAIN.test((attribute(node, "type") ?? "").toLowerCase());
  const editable = attribute(node, "contenteditable");
  return editable !== undefined && editable.toLowerCase() !== "false";
}

function walk(node: Fields, frame: string, email: string, found: Found, drawn = false): void {
  const name = text(node.nodeName).toUpperCase();
  const id = typeof node.backendNodeId === "number" ? node.backendNodeId : 0;
  if (node.nodeType === 3) {
    const said = text(node.nodeValue);
    if (email !== "" && said.toLowerCase().includes(email)) found.empty.push({ frame, node: id });
    if (drawn && said.trim() !== "") found.drawn.push(said);
    return;
  }
  if (UNSEEN.test(name)) return;
  if (isField(node, name)) found.empty.push({ frame, node: id });
  // Shown in place of the choice's text, and nowhere in the layout.
  const label = /^OPT(?:ION|GROUP)$/.test(name) ? attribute(node, "label") : undefined;
  if (label) found.drawn.push(label);
  const inside = isRecord(node.contentDocument) ? node.contentDocument : null;
  if (inside) walk(inside, text(node.frameId) || frame, email, found);
  else if (/^(?:IFRAME|FRAME|FENCEDFRAME)$/.test(name)) {
    if (text(node.frameId)) found.apart.push(text(node.frameId));
    else found.closed = `a ${name.toLowerCase()}`;
  } else if (name === "EMBED" || name === "OBJECT") found.closed = `an ${name.toLowerCase()}`;
  for (const root of list(node.shadowRoots)) {
    walk(root, frame, email, found, drawn || root.shadowRootType === "user-agent");
  }
  for (const one of list(node.children)) {
    walk(one, frame, email, found, drawn || name === "SELECT");
  }
}

/** Runs in a world of Wake's own, where no script of the page has changed what these do. */
const EMPTY = `function () {
  if (this.nodeType === 3) { this.data = "\\u2026"; return; }
  if (this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement) this.value = "";
  else this.textContent = "";
}`;

const strings = (snapshot: Fields): ((at: unknown) => string) => {
  const all = Array.isArray(snapshot.strings) ? snapshot.strings : [];
  return (at) => (typeof at === "number" && at >= 0 ? text(all[at]) : "");
};
const array = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/**
 * The page's text as it is laid out in one session, told three ways: by the
 * lines somebody sees; by what flows together, since a word can go on in the
 * next line in another element; and as it was written, where the page shows
 * it in capitals. Something the scrubber knows shows in one of them.
 */
function laidOut(snapshot: Fields): string[] {
  const at = strings(snapshot);
  const told: string[] = [];
  for (const { layout, nodes } of list(snapshot.documents)) {
    if (!isRecord(layout) || !isRecord(nodes)) continue;
    const [texts, bounds, styles, index] = [
      array(layout.text),
      array(layout.bounds),
      array(layout.styles),
      array(layout.nodeIndex),
    ];
    const written = array(nodes.nodeValue);
    let [line, flow, raw] = ["", "", ""];
    let [top, right] = [Number.NaN, Number.NaN];
    texts.forEach((one, i) => {
      const said = at(one);
      const display = at(array(styles[i])[0]);
      if (
        said === "" &&
        display !== "" &&
        !display.startsWith("inline") &&
        display !== "contents"
      ) {
        told.push(flow, raw);
        [flow, raw] = ["", ""];
      }
      flow += said;
      const node = index[i];
      raw += said === "" ? "" : at(typeof node === "number" ? written[node] : -1) || said;
      if (said.trim() === "") return;
      const box = array(bounds[i]);
      const [x, y, width] = [Number(box[0]), Number(box[1]), Number(box[2])];
      // Pieces that touch are one word to whoever looks at it.
      if (Math.abs(y - top) < 4 && x >= right - 1) line += x - right < 1.5 ? said : ` ${said}`;
      else {
        told.push(line);
        line = said;
      }
      [top, right] = [y, x + width];
    });
    told.push(line, flow, raw);
  }
  return [...new Set(told.map((one) => one.trim()).filter((one) => one !== ""))];
}

type Read = { lines: string[] } | { none: string };

/** One pass over every document of the page, `visit` for each with what is in it. */
async function each(
  chrome: Chrome,
  frames: Frames,
  email: string,
  visit: (session: string, found: Found) => Promise<void>,
): Promise<string | null> {
  const reached = new Set<string>();
  const waiting = [frames.page];
  for (let session = waiting.shift(); session !== undefined; session = waiting.shift()) {
    const { root } = await chrome.send("DOM.getDocument", { depth: -1, pierce: true }, session);
    const { frameTree } = await chrome.send("Page.getFrameTree", {}, session);
    if (!isRecord(root) || !isRecord(frameTree) || !isRecord(frameTree.frame)) {
      return "the page can't be read";
    }
    const found = nothing();
    walk(root, text(frameTree.frame.id), email, found);
    if (found.closed) return `there is ${found.closed} in the page, which can't be read`;
    for (const frame of found.apart) {
      const its = frames.apart.get(frame);
      if (!its) return "there is a frame in the page that can't be read";
      if (!reached.has(frame)) waiting.push(its);
      reached.add(frame);
    }
    await visit(session, found);
  }
  return null;
}

/** Empties every field, and every text with `email` in it; why it can't, or null. */
export async function empty(chrome: Chrome, frames: Frames, email: string): Promise<string | null> {
  return await each(chrome, frames, email.toLowerCase(), async (session, found) => {
    const worlds = new Map<string, unknown>();
    for (const { frame, node } of found.empty) {
      if (!worlds.has(frame)) {
        const world = { frameId: frame, worldName: "wake" };
        const made = await chrome.send("Page.createIsolatedWorld", world, session);
        worlds.set(frame, made.executionContextId);
      }
      const where = { backendNodeId: node, executionContextId: worlds.get(frame) };
      const { object } = await chrome.send("DOM.resolveNode", where, session);
      const objectId = isRecord(object) ? object.objectId : undefined;
      const call = { objectId, functionDeclaration: EMPTY };
      await chrome.send("Runtime.callFunctionOn", call, session);
    }
  });
}

/** Every line of text on the page, or why it can't be told. */
export async function read(chrome: Chrome, frames: Frames): Promise<Read> {
  const lines: string[] = [];
  const none = await each(chrome, frames, "", async (session, found) => {
    const how = { computedStyles: ["display"] };
    lines.push(...laidOut(await chrome.send("DOMSnapshot.captureSnapshot", how, session)));
    lines.push(...found.drawn);
  });
  return none ? { none } : { lines };
}

/** Whether `email` is still there, also in pieces, or with a line's end or spaces in it. */
export function shows(lines: readonly string[], email: string): boolean {
  const bare = (one: string): string => one.replace(/\s+/g, "").toLowerCase();
  return email !== "" && bare(lines.join("")).includes(bare(email));
}
