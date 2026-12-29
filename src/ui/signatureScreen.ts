import { detectSignature } from "../effects/signature";
import { mountSignatureEditor, SignatureTool } from "../effects/signatureEditor";
import { safeBase } from "../safeBase";
import { store } from "../store";
import { Photo, photoState, sameCrop, signatureOf } from "../types";
import { attachCompare } from "./compare";
import { $, errorText, notify, urlFor } from "./dom";
import { nav } from "./nav";
import { attachZoom } from "./zoom";

type Editor = Awaited<ReturnType<typeof mountSignatureEditor>>;
type Session = { photo: Photo; shown: Blob | null; id: string; key: string; imageUrl: string; editor: Editor | null };

const HINT = "Highlighted strokes shine. Tap a mark that isn't ink to remove it.";
const REMOVED = "Removed. Undo brings it back.";
const TOOL_HINTS = { paint: "Painting. Drag over ink to add it.", erase: "Erasing. Drag to remove parts, tap to remove a whole mark." };
const CONTROLS = ["find", "paint", "erase", "save"];
const HISTORY_LIMIT = 11;
const CHECK_MARKS = "Found. Tap any mark that isn't ink to remove it.";

export function createSignatureScreen(onCommit: (photo: Photo) => void) {
  const host = $("signature-host");
  const zoom = attachZoom($("signature-stage"), { editing: true });
  let session: Session | null = null;
  let finding = false;
  let masks: (string | null)[] = [null];
  let undoing = false;
  let removed = false;
  const compare = attachCompare($<HTMLButtonElement>("compare-signature"), $("signature-stage"), () => session?.shown, { frame: () => host.firstElementChild });

  const say = (text: string) => { $("signature-status").textContent = text; };

  const sync = () => {
    const busy = finding || !session?.editor;
    for (const name of CONTROLS) $<HTMLButtonElement>(`signature-${name}`).disabled = busy;
    $<HTMLButtonElement>("signature-undo").disabled = busy || masks.length < 2;
    $<HTMLButtonElement>("signature-clear").disabled = busy || masks.at(-1) === null;
  };

  const track = (mask: string | null) => {
    if (mask === masks.at(-1)) return;
    if (undoing) masks.pop();
    else masks = [...masks, mask].slice(-HISTORY_LIMIT);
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

  const open = async (photo: Photo) => {
    if (!photo.output || photoState(photo) !== "ready") return;
    const signature = signatureOf(photo);
    const own: Session = { photo, shown: null, id: photo.id, key: photo.renderedKey, imageUrl: "", editor: null };
    session = own;
    finding = false;
    zoom.reset();
    masks = [null];
    say("Opening…");
    sync();
    try {
      const { image, shield } = (await safeBase(photo))!;
      own.shown = image;
      own.imageUrl = urlFor(image);
      const editor = await mountSignatureEditor(host, { imageUrl: own.imageUrl, signatureUrl: signature ? urlFor(signature) : null, shieldUrl: shield && urlFor(shield), onChange: (mask) => {
        if (session !== own) return;
        track(mask);
        if (removed) say(HINT);
        removed = false;
      }, onRemoved: () => { if (session !== own) return; removed = true; say(REMOVED); } });
      if (session !== own) return editor.destroy();
      own.editor = editor;
      masks = [editor.getSignatureUrl()];
      setTool("paint");
      say(signature ? HINT : "Tap Find, or paint over the strokes.");
      sync();
    } catch (error) {
      if (session === own) say(`Couldn't open the signature editor: ${errorText(error)}`);
    }
  };

  $("signature-find").addEventListener("click", async () => {
    const own = session;
    if (!own?.editor) return;
    finding = true;
    sync();
    say("Looking for the signature…");
    try {
      const result = await detectSignature(own.imageUrl);
      if (session !== own) return;
      if (result.status === "found") await own.editor!.load(result.signatureUrl);
      say(result.status === "found" ? CHECK_MARKS : result.message);
    } catch (error) {
      if (session === own) say(`Signature detection failed: ${errorText(error)}`);
    }
    if (session !== own) return;
    finding = false;
    sync();
  });
  $("signature-save").addEventListener("click", async () => {
    const own = session;
    if (!own?.editor) return;
    try {
      const url = own.editor.getSignatureUrl();
      const signature = url ? { key: own.key, blob: await (await fetch(url)).blob() } : null;
      let previous: Photo | undefined;
      await store.update(own.id, (photo) => {
        if (!sameCrop(photo, own.photo) || photoState(photo) !== "ready") throw new Error("Crop changed. Reopen Signature.");
        previous = photo;
        return { signature };
      });
      if (previous) onCommit(previous);
      notify("Signature saved.");
      if (session === own) nav.back();
    } catch (error) {
      notify(`Couldn't save the ink area: ${errorText(error)}`);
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
