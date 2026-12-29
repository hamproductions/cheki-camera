import { createCanvas, loadImage } from "./canvas";
import { removePatch } from "./inkPatch";
import { INK_HEIGHT } from "../imaging/chekiModel";
import { COVER } from "../imaging/inkCover";

export type SignatureTool = "paint" | "erase";
export type SignatureEditorOptions = {
  imageUrl: string;
  signatureUrl?: string | null;
  shieldUrl?: string | null;
  onChange?: (signatureUrl: string | null) => void;
  onRemoved?: () => void;
};

const MAX_SIDE = 2048;
const UNDO_LIMIT = 10;
const BRUSH = { paint: 0.014, erase: 0.05 };
/** On screen: how far a finger may move and still tap, and how far beside a mark it may land. */
const TAP = { move: 8, reach: 16 };
/** Pieces the search counted as one mark go with one tap. */
const PATCH_GAP = COVER.gap / INK_HEIGHT;

/** Stops the highlight from tracing censored shapes. The strokes underneath are kept, only not drawn. */
function hideUnder(layer: HTMLCanvasElement, shield: HTMLImageElement) {
  const open = createCanvas(layer.width, layer.height);
  open.context.fillRect(0, 0, layer.width, layer.height);
  open.context.globalCompositeOperation = "destination-out";
  open.context.drawImage(shield, 0, 0, layer.width, layer.height);
  const url = `url("${open.canvas.toDataURL()}")`;
  for (const prefix of ["", "-webkit-"]) {
    layer.style.setProperty(`${prefix}mask-image`, url);
    layer.style.setProperty(`${prefix}mask-size`, "100% 100%");
  }
}

export async function mountSignatureEditor(container: HTMLElement, { imageUrl, signatureUrl, shieldUrl, onChange, onRemoved }: SignatureEditorOptions) {
  const [photo, signature, shield] = await Promise.all([loadImage(imageUrl), signatureUrl ? loadImage(signatureUrl) : null, shieldUrl ? loadImage(shieldUrl) : null]);
  const scale = Math.min(1, MAX_SIDE / Math.max(photo.naturalWidth, photo.naturalHeight));
  const { canvas, context } = createCanvas(photo.naturalWidth * scale, photo.naturalHeight * scale);
  const { width, height } = canvas;
  const source = createCanvas(width, height);
  source.context.drawImage(photo, 0, 0, width, height);
  const ink = context.createPattern(source.canvas, "no-repeat");
  if (!ink) throw new Error("Canvas unavailable");

  const wrapper = document.createElement("div");
  wrapper.style.cssText = `position:relative;margin-inline:auto;width:min(100%,calc(var(--foil-max-height,70vh) * ${width / height}))`;
  const backdrop = document.createElement("img");
  backdrop.src = imageUrl;
  backdrop.alt = "Photo being edited";
  backdrop.style.cssText = "display:block;width:100%;filter:brightness(.4)";
  canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;touch-action:none;cursor:crosshair;filter:drop-shadow(0 0 1px #ff4fa3) drop-shadow(0 0 1px #ff4fa3)";
  canvas.setAttribute("aria-label", "Signature mask. Drag to paint or erase, tap a mark to remove it.");
  if (shield) hideUnder(canvas, shield);
  wrapper.append(backdrop, canvas);
  container.replaceChildren(wrapper);
  const show = (mask: CanvasImageSource) => {
    context.drawImage(mask, 0, 0, width, height);
    context.globalCompositeOperation = "source-in";
    context.drawImage(source.canvas, 0, 0);
    context.globalCompositeOperation = "source-over";
  };
  if (signature) show(signature);
  const initial = context.getImageData(0, 0, width, height);

  const history: ImageData[] = [];
  const abort = new AbortController();
  const options = { signal: abort.signal };
  let tool: SignatureTool = "paint";
  let last: { x: number; y: number } | null = null;
  /** Where a finger went down, until it moves far enough to draw. */
  let pressed: { x: number; y: number; at: { x: number; y: number } } | null = null;
  let pointer: number | null = null;
  let revertible = false;

  const getSignatureUrl = () => {
    const { data } = context.getImageData(0, 0, width, height);
    for (let i = 3; i < data.length; i += 4) if (data[i] > 127) return canvas.toDataURL("image/png");
    return null;
  };
  const changed = () => onChange?.(getSignatureUrl());
  const remember = () => {
    history.push(context.getImageData(0, 0, width, height));
    if (history.length > UNDO_LIMIT) history.shift();
  };
  const position = (event: PointerEvent) => {
    const box = canvas.getBoundingClientRect();
    return { x: ((event.clientX - box.left) / box.width) * width, y: ((event.clientY - box.top) / box.height) * height };
  };
  const stroke = (to: { x: number; y: number }) => {
    const from = last ?? to;
    context.globalCompositeOperation = tool === "erase" ? "destination-out" : "source-over";
    context.strokeStyle = tool === "erase" ? "#000" : ink;
    context.lineWidth = Math.max(width, height) * BRUSH[tool];
    context.lineCap = "round";
    context.beginPath();
    context.moveTo(from.x, from.y);
    context.lineTo(to.x + 0.01, to.y);
    context.stroke();
    context.globalCompositeOperation = "source-over";
    last = to;
  };

  const draw = (at: { x: number; y: number }) => {
    pressed = null;
    remember();
    revertible = true;
    stroke(at);
  };
  /** A tap takes a whole patch away, unless a second one makes it a zoom. Where there is none it leaves a dot, like the brush always did. */
  const tap = (at: { x: number; y: number }) => {
    const pixels = context.getImageData(0, 0, width, height), scale = width / canvas.getBoundingClientRect().width;
    if (removePatch(pixels, at, TAP.reach * scale, Math.ceil(Math.max(width, height) * PATCH_GAP))) {
      pressed = null;
      remember();
      revertible = true;
      context.putImageData(pixels, 0, 0);
      changed();
      return onRemoved?.();
    }
    draw(at);
    changed();
  };

  canvas.addEventListener("pointerdown", (event) => {
    if (pointer !== null) return;
    pointer = event.pointerId;
    canvas.setPointerCapture(event.pointerId);
    revertible = false;
    last = null;
    pressed = { x: event.clientX, y: event.clientY, at: position(event) };
  }, options);
  canvas.addEventListener("pointermove", (event) => {
    if (event.pointerId !== pointer) return;
    if (pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < TAP.move) return;
    if (pressed) draw(pressed.at);
    stroke(position(event));
  }, options);
  for (const type of ["pointerup", "pointercancel"] as const) {
    canvas.addEventListener(type, (event) => {
      if (event.pointerId !== pointer) return;
      pointer = null;
      if (pressed && type === "pointerup") tap(pressed.at);
      else if (pressed) pressed = null;
      else changed();
    }, options);
  }

  canvas.addEventListener("zoomtakeover", () => {
    pointer = null;
    pressed = null;
    const previous = revertible ? history.pop() : null;
    revertible = false;
    if (!previous) return;
    context.putImageData(previous, 0, 0);
    changed();
  }, options);

  return {
    setTool(next: SignatureTool) {
      tool = next;
    },
    async load(url: string) {
      const mask = await loadImage(url);
      remember();
      context.clearRect(0, 0, width, height);
      show(mask);
      changed();
    },
    undo() {
      const previous = history.pop();
      if (!previous) return;
      context.putImageData(previous, 0, 0);
      changed();
    },
    reset() {
      remember();
      context.putImageData(initial, 0, 0);
      changed();
    },
    clear() {
      remember();
      context.clearRect(0, 0, width, height);
      changed();
    },
    getSignatureUrl,
    destroy() {
      abort.abort();
      wrapper.remove();
    }
  };
}
