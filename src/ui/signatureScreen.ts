import { detectSignature } from "../effects/signature";
import { mountSignatureEditor, SignatureTool } from "../effects/signatureEditor";
import { store } from "../store";
import { Photo, photoState, signatureOf } from "../types";
import { attachCompare } from "./compare";
import { $, errorText, notify, urlFor } from "./dom";
import { nav } from "./nav";
import { attachZoom } from "./zoom";

type Editor = Awaited<ReturnType<typeof mountSignatureEditor>>;
type Session = { output: Blob; id: string; key: string; imageUrl: string; editor: Editor | null };

const HINT = "Highlighted strokes get the metallic finish.";
const TOOL_HINTS = { paint: "Painting. Drag over ink to add it.", erase: "Erasing. Drag to remove marks." };
const CONTROLS = ["find", "paint", "erase", "undo", "clear", "save"];

export function createSignatureScreen(onCommit: (photo: Photo) => void) {
  const host = $("signature-host");
  const zoom = attachZoom($("signature-stage"), { editing: true });
  let session: Session | null = null;
  let finding = false;
  const compare = attachCompare($<HTMLButtonElement>("compare-signature"), $("signature-stage"), () => session?.output, { frame: () => host.firstElementChild });

  const say = (text: string) => { $("signature-status").textContent = text; };

  const sync = () => {
    for (const name of CONTROLS) $<HTMLButtonElement>(`signature-${name}`).disabled = finding || !session?.editor;
  };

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
    const own: Session = { output: photo.output, id: photo.id, key: photo.renderedKey, imageUrl: urlFor(photo.output), editor: null };
    session = own;
    finding = false;
    zoom.reset();
    say("Opening…");
    sync();
    try {
      const editor = await mountSignatureEditor(host, { imageUrl: own.imageUrl, signatureUrl: signature ? urlFor(signature) : null });
      if (session !== own) return editor.destroy();
      own.editor = editor;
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
      say(result.status === "found" ? `Found. ${HINT}` : result.message);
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
        if (photo.output !== own.output || photo.renderedKey !== own.key || photoState(photo) !== "ready") throw new Error("Crop changed. Reopen Signature.");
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
  $("signature-undo").addEventListener("click", () => session?.editor?.undo());
  $("signature-clear").addEventListener("click", () => session?.editor?.clear());

  return { open, close };
}
