import { detectSignature } from "../effects/signature";
import { mountSignatureEditor, SignatureTool } from "../effects/signatureEditor";
import { safeBase } from "../safeBase";
import { store } from "../store";
import { Photo, photoState, sameCrop, signatureOf } from "../types";
import { attachCompare } from "./compare";
import { $, errorText, notify } from "./dom";
import { nav } from "./nav";
import { FINISHING, whenReady } from "./whenReady";
import { attachZoom } from "./zoom";

type Editor = Awaited<ReturnType<typeof mountSignatureEditor>>;
type Session = { photo: Photo; shown: Blob | null; id: string; key: string; editor: Editor | null };

const HINT = "Highlighted strokes shine. Tap a mark that isn't ink to remove it.";
const REMOVED = "Removed. Undo brings it back.";
const TOOL_HINTS = { paint: "Painting. Drag over ink to add it.", erase: "Erasing. Drag to remove parts, tap to remove a whole mark." };
const CONTROLS = ["find", "paint", "erase", "save"];
const HISTORY_LIMIT = 11;
const CHECK_MARKS = "Signature found. Tap any mark that isn't ink to remove it.";

export function createSignatureScreen(onCommit: (photo: Photo) => () => void) {
  const host = $("signature-host");
  const zoom = attachZoom($("signature-stage"), { editing: true });
  let session: Session | null = null;
  let finding = false;
  /** Whether anything was marked, after each change that can be undone. */
  let marked = [false];
  let undoing = false;
  let removed = false;
  const compare = attachCompare($<HTMLButtonElement>("compare-signature"), $("signature-stage"), () => session?.shown, { frame: () => host.firstElementChild });

  const say = (text: string) => { $("signature-status").textContent = text; };

  const sync = () => {
    const busy = finding || !session?.editor;
    for (const name of CONTROLS) $<HTMLButtonElement>(`signature-${name}`).disabled = busy;
    $<HTMLButtonElement>("signature-undo").disabled = busy || marked.length < 2;
    $<HTMLButtonElement>("signature-clear").disabled = busy || !marked.at(-1);
  };

  const track = (now: boolean) => {
    if (undoing && marked.length > 1) marked.pop();
    else if (!undoing) marked = [...marked, now].slice(-HISTORY_LIMIT);
    sync();
  };

  const undo = () => {
    undoing = true;
    session?.editor?.undo();
    undoing = false;
  };
  host.addEventListener("zoomtakeover", () => {
    undoing = true;
    queueMicrotask(() => { undoing = false; });
  }, true);

  const setTool = (tool: SignatureTool) => {
    session?.editor?.setTool(tool);
    for (const name of ["paint", "erase"]) $(`signature-${name}`).setAttribute("aria-pressed", String(name === tool));
  };

  const close = () => {
    compare.reset();
    session?.editor?.destroy();
    session = null;
    finding = false;
    host.replaceChildren();
  };

  const open = async (wanted: Photo) => {
    const own: Session = { photo: wanted, shown: null, id: wanted.id, key: "", editor: null };
    session = own;
    finding = false;
    zoom.reset();
    marked = [false];
    say(photoState(wanted) === "pending" ? FINISHING : "Opening…");
    sync();
    const photo = await whenReady(wanted.id, () => session !== own);
    if (session !== own) return;
    if (!photo) return void nav.back();
    const signature = signatureOf(photo);
    Object.assign(own, { photo, key: photo.renderedKey });
    try {
      const { image, shield } = (await safeBase(photo))!;
      own.shown = image;
      const editor = await mountSignatureEditor(host, { image, signature, shield, onChange: (now) => {
        if (session !== own) return;
        track(now);
        if (removed) say(HINT);
        removed = false;
      }, onRemoved: () => { if (session !== own) return; removed = true; say(REMOVED); } });
      if (session !== own) return editor.destroy();
      own.editor = editor;
      marked = [!!signature];
      setTool("paint");
      say(signature ? HINT : "Tap Find, or paint over the strokes.");
      sync();
    } catch (error) {
      if (session === own) say(`Couldn't open Signature. Try again. (${errorText(error)})`);
    }
  };

  $("signature-find").addEventListener("click", async () => {
    const own = session;
    if (!own?.editor || !own.shown) return;
    finding = true;
    sync();
    say("Looking for the signature…");
    try {
      const result = await detectSignature(own.shown);
      if (session !== own) return;
      if (result.status === "found") await own.editor!.load(result.signature);
      say(result.status === "found" ? CHECK_MARKS : result.message);
    } catch (error) {
      if (session === own) say(`Couldn't look for the signature. Paint over it by hand or try again. (${errorText(error)})`);
    }
    if (session !== own) return;
    finding = false;
    sync();
  });
  $("signature-save").addEventListener("click", async () => {
    const own = session;
    if (!own?.editor) return;
    try {
      const blob = await own.editor.signature(), signature = blob && { key: own.key, blob };
      let previous: Photo | undefined;
      const writing = store.update(own.id, (photo) => {
        if (!sameCrop(photo, own.photo) || photoState(photo) !== "ready") throw new Error("Crop changed. Reopen Signature.");
        previous = photo;
        return { signature };
      });
      if (!previous) return await writing;
      const forget = onCommit(previous);
      if (session === own) nav.back();
      await writing.catch((error) => {
        forget();
        throw error;
      });
      notify("Signature saved.");
    } catch (error) {
      notify(`Couldn't save the signature. Try again. (${errorText(error)})`);
    }
  });
  for (const tool of ["paint", "erase"] as const) $(`signature-${tool}`).addEventListener("click", () => {
    setTool(tool);
    say(TOOL_HINTS[tool]);
  });
  $("signature-undo").addEventListener("click", undo);
  $("signature-clear").addEventListener("click", () => session?.editor?.clear());

  return { open, close };
}
