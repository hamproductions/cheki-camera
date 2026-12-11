import { canvasBlob, createCanvas, loadImage } from "../effects/canvas";
import { firstEmoji } from "./emoji";
import { detectFaces } from "./faces";
import { emojiChoices, loadCensorPreferences, saveCensorPreferences, withRecent } from "./preferences";
import { Circle, circles, circlesForFaces, createCircle, isCovered, isMaskEmpty, paintMask, Point, putCircle, Regions, removeCircle, restoreRegions, Stroke } from "./regions";
import { clampStrength, drawMasked, effectLayer, withEmoji } from "./render";
import type { CensorEdit, CensorStyle, Mark } from "./types";
import { createView } from "./view";

export type CensorEditorOptions = {
  imageUrl: string;
  initial?: CensorEdit | null;
  requireMask?: boolean;
  onSave: (edit: CensorEdit | null) => void | Promise<void>;
  onCancel: () => void;
};

type Tool = "circle" | "brush" | "erase";
type Gesture = { pointer: number } & ({ stroke: Stroke } | { circle: Circle; grab: Point; moved: boolean });

const MAX_SIDE = 1280;
const UNDO_LIMIT = 50;
const TOUCH_RADIUS = 22;
const EFFECT_DELAY = 120;
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const HINTS: Record<Tool, string> = {
  circle: "Tap to add a circle. Drag a circle to move it.",
  brush: "Drag over anything to hide it.",
  erase: "Drag to uncover."
};

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export async function mountCensorEditor(host: HTMLElement, { imageUrl, initial, requireMask = false, onSave, onCancel }: CensorEditorOptions) {
  const baseMask = initial?.regions ? initial.baseMask : initial?.mask;
  const [image, base] = await Promise.all([loadImage(imageUrl), baseMask ? createImageBitmap(baseMask) : null]);
  const scale = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
  const photo = createCanvas(image.naturalWidth * scale, image.naturalHeight * scale);
  const { width, height } = photo.canvas;
  photo.context.drawImage(image, 0, 0, width, height);
  const mask = createCanvas(width, height);
  const scratch = createCanvas(width, height);
  const long = Math.max(width, height);

  const view = createView(host);
  const { canvas } = view;
  canvas.width = width;
  canvas.height = height;
  canvas.style.width = `min(100%, calc(100cqh * ${width / height}))`;
  const context = canvas.getContext("2d")!;

  let regions: Regions = initial?.regions && initial.regionSize ? restoreRegions(initial.regions, initial.regionSize, width, height) : { base: !!base, items: [] };
  const history: Regions[] = [];
  let tool: Tool = "circle";
  let preferences = loadCensorPreferences();
  let style: CensorStyle = initial?.style ?? preferences.style ?? "pixelate";
  let emoji = initial?.emoji ?? preferences.emoji;
  const baseMarks = (initial?.regions ? initial.baseMarks : initial?.marks) ?? [];
  let strength = clampStrength(initial?.strength ?? 0.5);
  const radius = { circle: circles(regions)[0]?.r ?? long * 0.09, brush: long * 0.04 };
  let selected: number | null = null;
  let gesture: Gesture | null = null;
  let revertible = false;
  let effect = effectLayer(photo.canvas, width, height, style, strength);
  let frame = 0;
  let effectTimer = 0;
  let clears = 0;
  let finding = false;
  let saving = false;
  let sliding = false;
  let alive = true;
  const abort = new AbortController();
  const listen = { signal: abort.signal };

  const say = (text: string) => { view.status.textContent = text; };
  const selection = () => circles(regions).find((circle) => circle.id === selected);
  const marksOf = (): Mark[] => [
    ...(regions.base ? baseMarks : []),
    ...circles(regions).map((circle) => ({ x: circle.x / width, y: circle.y / height, r: circle.r / long }))
  ];
  const cssPixel = () => width / (canvas.getBoundingClientRect().width || width);

  const draw = () => {
    frame = 0;
    paintMask(mask.context, base, regions);
    context.drawImage(photo.canvas, 0, 0);
    drawMasked(context, effect, mask.canvas, scratch);
    withEmoji(context, { style, emoji, marks: marksOf() });
    if (tool !== "circle") return;
    const unit = cssPixel();
    for (const circle of circles(regions)) {
      context.beginPath();
      context.arc(circle.x, circle.y, circle.r, 0, Math.PI * 2);
      context.setLineDash([]);
      context.lineWidth = unit * (circle.id === selected ? 4 : 3);
      context.strokeStyle = "rgb(0 0 0 / .6)";
      context.stroke();
      context.setLineDash(circle.id === selected ? [unit * 8, unit * 5] : []);
      context.lineWidth = unit * (circle.id === selected ? 2.5 : 1.5);
      context.strokeStyle = "#fff";
      context.stroke();
    }
  };
  const redraw = () => { frame ||= requestAnimationFrame(draw); };

  const sync = () => {
    for (const button of view.choices("tool")) button.setAttribute("aria-pressed", String(button.dataset.tool === tool));
    for (const button of view.choices("style")) button.setAttribute("aria-pressed", String(button.dataset.style === style));
    const current = tool === "circle" ? selection()?.r ?? radius.circle : radius.brush;
    view.radius.value = String((current / long) * 100);
    view.strengthRow.hidden = style === "emoji";
    view.emojiRow.hidden = style !== "emoji";
    for (const button of view.emojiList.querySelectorAll("button")) button.setAttribute("aria-pressed", String(button.dataset.emoji === emoji));
    view.button("find").disabled = finding;
    view.button("remove").disabled = tool !== "circle" || !selection();
    view.button("undo").disabled = !history.length;
    view.button("clear").disabled = !regions.base && !regions.items.length;
    paintMask(mask.context, base, regions);
    view.button("save").disabled = saving || finding || requireMask && isMaskEmpty(mask.context);
    view.button("remove-protection").hidden = !requireMask;
    view.button("remove-protection").disabled = saving || finding;
    redraw();
  };

  const renderEmojiChoices = () => {
    view.emojiList.replaceChildren(...emojiChoices(preferences.recents).map((choice) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "emoji-choice";
      button.dataset.emoji = choice;
      button.textContent = choice;
      button.addEventListener("click", () => pick(choice), listen);
      return button;
    }));
  };

  const pick = (choice: string) => {
    emoji = choice;
    preferences = { ...preferences, style, emoji, recents: withRecent(preferences.recents, choice) };
    saveCensorPreferences(preferences);
    renderEmojiChoices();
    sync();
  };

  const remember = () => {
    history.push(regions);
    if (history.length > UNDO_LIMIT) history.shift();
  };

  const add = (point: Point) => {
    remember();
    const circle = createCircle(point.x, point.y, radius.circle);
    regions = putCircle(regions, circle);
    selected = circle.id;
    return circle;
  };

  const move = (circle: Circle, x: number, y: number) => {
    regions = putCircle(regions, { ...circle, x: Math.min(width, Math.max(0, x)), y: Math.min(height, Math.max(0, y)) });
  };

  const remove = () => {
    if (!selection()) return;
    remember();
    regions = removeCircle(regions, selected!);
    selected = null;
    sync();
  };

  const position = (event: PointerEvent): Point => {
    const box = canvas.getBoundingClientRect();
    return { x: ((event.clientX - box.left) / box.width) * width, y: ((event.clientY - box.top) / box.height) * height };
  };

  canvas.addEventListener("pointerdown", (event) => {
    if (gesture || event.button !== 0) return;
    canvas.setPointerCapture(event.pointerId);
    const point = position(event);
    revertible = true;
    if (tool === "circle") {
      const reach = TOUCH_RADIUS * cssPixel();
      const hit = circles(regions).reverse().find((circle) => Math.hypot(circle.x - point.x, circle.y - point.y) <= Math.max(circle.r, reach));
      revertible = !hit;
      const circle = hit ?? add(point);
      selected = circle.id;
      gesture = { pointer: event.pointerId, circle, grab: { x: circle.x - point.x, y: circle.y - point.y }, moved: !hit };
    } else {
      remember();
      const stroke: Stroke = { kind: "stroke", erase: tool === "erase", r: radius.brush, points: [point] };
      regions = { ...regions, items: [...regions.items, stroke] };
      gesture = { pointer: event.pointerId, stroke };
    }
    sync();
  }, listen);

  canvas.addEventListener("pointermove", (event) => {
    if (event.pointerId !== gesture?.pointer) return;
    const point = position(event);
    if ("stroke" in gesture) gesture.stroke.points.push(point);
    else {
      const x = point.x + gesture.grab.x, y = point.y + gesture.grab.y;
      if (!gesture.moved) {
        if (Math.hypot(x - gesture.circle.x, y - gesture.circle.y) < 4 * cssPixel()) return;
        remember();
        revertible = true;
        gesture.moved = true;
      }
      const circle = selection();
      if (circle) move(circle, x, y);
    }
    redraw();
  }, listen);

  for (const type of ["pointerup", "pointercancel"] as const) {
    canvas.addEventListener(type, (event) => {
      if (event.pointerId !== gesture?.pointer) return;
      gesture = null;
      sync();
    }, listen);
  }

  canvas.addEventListener("zoomtakeover", () => {
    gesture = null;
    if (revertible) regions = history.pop() ?? regions;
    revertible = false;
    sync();
  }, listen);
  canvas.addEventListener("zoomchange", redraw, listen);

  canvas.addEventListener("keydown", (event) => {
    if (tool !== "circle") return;
    const arrow = ARROWS[event.key];
    const circle = selection();
    if (event.key === "Enter" || event.key === " ") add({ x: width / 2, y: height / 2 });
    else if (event.key === "Delete" || event.key === "Backspace") remove();
    else if (arrow && circle) {
      if (!event.repeat) remember();
      const step = long * (event.shiftKey ? 0.05 : 0.01);
      move(circle, circle.x + arrow[0] * step, circle.y + arrow[1] * step);
    } else return;
    event.preventDefault();
    sync();
  }, listen);

  view.radius.addEventListener("input", () => {
    const r = (Number(view.radius.value) / 100) * long;
    if (tool !== "circle") radius.brush = r;
    else {
      radius.circle = r;
      const circle = selection();
      if (circle) {
        if (!sliding) remember();
        sliding = true;
        regions = putCircle(regions, { ...circle, r });
      }
    }
    sync();
  }, listen);
  view.radius.addEventListener("change", () => { sliding = false; }, listen);

  const refreshEffect = (delay: number) => {
    clearTimeout(effectTimer);
    effectTimer = window.setTimeout(() => {
      effect = effectLayer(photo.canvas, width, height, style, strength);
      redraw();
    }, delay);
  };
  view.strength.value = String(Math.round(strength * 100));
  view.strength.addEventListener("input", () => {
    strength = clampStrength(Number(view.strength.value) / 100);
    refreshEffect(EFFECT_DELAY);
  }, listen);

  for (const button of view.choices("style")) button.addEventListener("click", () => {
    style = button.dataset.style as CensorStyle;
    preferences = { ...preferences, style };
    saveCensorPreferences(preferences);
    refreshEffect(0);
    sync();
  }, listen);
  view.emojiInput.addEventListener("input", (event) => {
    if ((event as InputEvent).isComposing) return;
    const typed = firstEmoji(view.emojiInput.value);
    if (typed) {
      view.emojiInput.value = "";
      pick(typed);
    }
  }, listen);
  view.emojiInput.addEventListener("change", () => { view.emojiInput.value = ""; }, listen);
  for (const button of view.choices("tool")) button.addEventListener("click", () => {
    tool = button.dataset.tool as Tool;
    say(HINTS[tool]);
    sync();
  }, listen);

  const findFaces = async () => {
    const generation = clears;
    finding = true;
    sync();
    say("Looking for faces…");
    try {
      const faces = await detectFaces(await (await fetch(imageUrl)).blob(), (progress) => {
        if (alive && generation === clears) say(`Looking for faces… ${Math.round(progress * 100)}%`);
      });
      if (!alive) return;
      if (generation !== clears) say("Face search discarded after Clear.");
      else {
        paintMask(mask.context, base, regions);
        const found = circlesForFaces(regions, faces, width, height).filter((circle) => !isCovered(mask.context, circle));
        if (found.length && !gesture) {
          tool = "circle";
          selected = found[0].id;
          radius.circle = found[0].r;
        }
        if (found.length) {
          remember();
          regions = { ...regions, items: [...regions.items, ...found] };
          say(`Added ${found.length} ${found.length === 1 ? "face" : "faces"}. Check for any that were missed.`);
        } else say(faces.length ? "Every face found already has a circle." : "No faces found. Tap the photo to add a circle.");
      }
    } catch (error) {
      if (!alive) return;
      say(`Face detection failed: ${errorText(error)}. Add circles by hand or try again.`);
    }
    finding = false;
    sync();
  };

  const save = async (allowEmpty = false) => {
    saving = true;
    sync();
    try {
      paintMask(mask.context, base, regions);
      const empty = isMaskEmpty(mask.context);
      if (requireMask && empty && !allowEmpty) throw new Error("Mark areas to hide, or choose Save without censor.");
      await onSave(empty ? null : { mask: await canvasBlob(mask.canvas), style, strength, emoji, marks: marksOf(), baseMarks: regions.base ? baseMarks : undefined, regions, regionSize: { width, height }, baseMask: regions.base ? baseMask : null });
    } catch (error) {
      if (alive) say(`Couldn't save: ${errorText(error)}`);
    }
    if (!alive) return;
    saving = false;
    sync();
  };

  view.button("find").addEventListener("click", findFaces, listen);
  view.button("remove").addEventListener("click", remove, listen);
  view.button("save").addEventListener("click", () => save(), listen);
  view.button("remove-protection").addEventListener("click", () => {
    regions = { base: false, items: [] };
    selected = null;
    clears++;
    save(true);
  }, listen);
  view.button("cancel").addEventListener("click", onCancel, listen);
  view.button("undo").addEventListener("click", () => {
    regions = history.pop() ?? regions;
    sync();
  }, listen);
  view.button("clear").addEventListener("click", () => {
    remember();
    regions = { base: false, items: [] };
    selected = null;
    clears++;
    sync();
  }, listen);

  renderEmojiChoices();
  const resize = new ResizeObserver(redraw);
  resize.observe(canvas);

  say(requireMask ? "Previous censor does not fit this crop. Mark areas to hide before saving." : initial ? HINTS.circle : "Tap Find faces, or tap the photo to add a circle.");
  sync();

  return {
    destroy() {
      if (!alive) return;
      alive = false;
      abort.abort();
      resize.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(effectTimer);
      base?.close();
      view.root.remove();
    }
  };
}
