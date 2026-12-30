import { canvasBlob, createCanvas } from "../effects/canvas";
import { engine } from "../engine/client";
import { firstEmoji } from "./emoji";
import { detectFaces } from "./faces";
import { emojiChoices, loadCensorPreferences, saveCensorPreferences, withRecent } from "./preferences";
import { Circle, circles, circlesForFaces, createCircle, isCovered, isMaskEmpty, paintMask, Point, putCircle, Regions, removeCircle, restoreRegions, Stroke } from "./regions";
import { clampStrength, drawMasked, withEmoji } from "./render";
import type { CensorEdit, CensorStyle, Mark } from "./types";
import { createView } from "./view";

export type CensorEditorOptions = {
  image: Blob;
  initial?: CensorEdit | null;
  requireMask?: boolean;
  onSave: (edit: CensorEdit | null) => void | Promise<void>;
  onCancel: () => void;
};

type Tool = "circle" | "brush" | "erase";
type Gesture = { pointer: number } & ({ stroke: Stroke } | { circle: Circle; grab: Point; moved: boolean; hit: boolean; client: Point } | { handle: Circle; grab: Point });
type Pinch = { ids: [number, number]; points: Map<number, Point>; circle: Circle; from: { span: number; angle: number; middle: Point } };

const MAX_SIDE = 1280;
const UNDO_LIMIT = 50;
const TOUCH_RADIUS = 22;
const EFFECT_DELAY = 120;
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const TURN_KEYS: Record<string, number> = { "[": -1, "]": 1 };
const SIZE_KEYS: Record<string, number> = { ",": 1 / 1.08, ".": 1.08 };
const TURN_STEP = Math.PI / 12;
const HANDLE_ANGLE = -Math.PI / 4;
const HANDLE_RADIUS = 11;
const MIN_RADIUS = 0.01;
const MAX_RADIUS = 1;
const PINCH_REACH = 2.5;
const PINCH_MIN_REACH = 120;
const HINTS: Record<Tool, string> = {
  circle: "Tap to add a circle. Drag a circle to move it, or drag its corner handle to resize and rotate.",
  brush: "Drag over anything to hide it.",
  erase: "Drag to uncover."
};

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export async function mountCensorEditor(host: HTMLElement, { image, initial, requireMask = false, onSave, onCancel }: CensorEditorOptions) {
  const baseMask = initial?.regions ? initial.baseMask : initial?.mask;
  const [photo, base] = await Promise.all([engine.picture(image, MAX_SIDE), baseMask ? createImageBitmap(baseMask) : null]);
  const { width, height } = photo;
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
  let pinch: Pinch | null = null;
  let claimed = false;
  let revertible = false;
  /** Hidden places are never shown uncovered, so an earlier censor waits for its effect. */
  let effect = initial ? await engine.effect(photo, style, strength) : null;
  let frame = 0;
  let effectTimer = 0, effects = 0;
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
    ...circles(regions).map((circle) => ({ x: circle.x / width, y: circle.y / height, r: circle.r / long, a: circle.a }))
  ];
  const cssPixel = () => width / (canvas.getBoundingClientRect().width || width);

  const handleSpot = (circle: Circle): Point => {
    const angle = circle.a + HANDLE_ANGLE;
    return { x: circle.x + Math.cos(angle) * circle.r, y: circle.y + Math.sin(angle) * circle.r };
  };
  const drawnHandle = (circle: Circle): Point => {
    const spot = handleSpot(circle), edge = HANDLE_RADIUS * cssPixel();
    return { x: Math.min(width - edge, Math.max(edge, spot.x)), y: Math.min(height - edge, Math.max(edge, spot.y)) };
  };
  const drawHandle = (circle: Circle, unit: number) => {
    const { x, y } = drawnHandle(circle);
    context.setLineDash([]);
    context.beginPath();
    context.arc(x, y, HANDLE_RADIUS * unit, 0, Math.PI * 2);
    context.fillStyle = "#fff";
    context.fill();
    context.lineWidth = unit * 2;
    context.strokeStyle = "rgb(0 0 0 / .6)";
    context.stroke();
    context.beginPath();
    context.arc(x, y, HANDLE_RADIUS * 0.5 * unit, Math.PI * 0.2, Math.PI * 1.7);
    context.lineWidth = unit * 2;
    context.strokeStyle = "#0b0b0d";
    context.stroke();
  };

  const draw = () => {
    frame = 0;
    paintMask(mask.context, base, regions);
    context.drawImage(photo, 0, 0);
    if (effect) drawMasked(context, effect, mask.canvas, scratch);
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
    const picked = selection();
    if (picked) drawHandle(picked, unit);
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

  const at = (clientX: number, clientY: number): Point => {
    const box = canvas.getBoundingClientRect();
    return { x: ((clientX - box.left) / box.width) * width, y: ((clientY - box.top) / box.height) * height };
  };
  const position = (event: PointerEvent) => at(event.clientX, event.clientY);

  const turnable = () => style === "emoji";
  const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));
  const reshape = (circle: Circle, change: Partial<Circle>) => {
    const next = { ...circle, ...change };
    next.r = Math.min(long * MAX_RADIUS, Math.max(long * MIN_RADIUS, next.r));
    next.x = Math.min(width, Math.max(0, next.x));
    next.y = Math.min(height, Math.max(0, next.y));
    regions = putCircle(regions, next);
    radius.circle = next.r;
    view.radius.value = String((next.r / long) * 100);
    redraw();
    return next;
  };
  const startPinch = (event: PointerEvent) => {
    const circle = selection();
    const first = gesture && "circle" in gesture ? gesture : null;
    if (!circle || !first) return;
    const points = new Map<number, Point>([[first.pointer, at(first.client.x, first.client.y)], [event.pointerId, position(event)]]);
    const [a, b] = Array.from(points.values());
    if (!first.moved) remember();
    revertible = true;
    gesture = null;
    pinch = { ids: [first.pointer, event.pointerId], points, circle, from: { span: Math.hypot(a.x - b.x, a.y - b.y) || 1, angle: Math.atan2(b.y - a.y, b.x - a.x), middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } } };
  };

  canvas.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    if (pinch === null && gesture && "circle" in gesture && gesture.hit && claimed && event.pointerId !== gesture.pointer) {
      claimed = false;
      canvas.setPointerCapture(event.pointerId);
      startPinch(event);
      return;
    }
    if (gesture || pinch) return;
    canvas.setPointerCapture(event.pointerId);
    const point = position(event);
    revertible = true;
    if (tool === "circle") {
      const reach = TOUCH_RADIUS * cssPixel();
      const picked = selection();
      if (picked && pinch === null) {
        const spot = drawnHandle(picked);
        if (Math.hypot(spot.x - point.x, spot.y - point.y) <= reach) {
          const at = handleSpot(picked);
          remember();
          revertible = true;
          gesture = { pointer: event.pointerId, handle: picked, grab: { x: at.x - point.x, y: at.y - point.y } };
          sync();
          return;
        }
      }
      const hit = circles(regions).reverse().find((circle) => Math.hypot(circle.x - point.x, circle.y - point.y) <= Math.max(circle.r, reach));
      revertible = !hit;
      const circle = hit ?? add(point);
      selected = circle.id;
      gesture = { pointer: event.pointerId, circle, grab: { x: circle.x - point.x, y: circle.y - point.y }, moved: !hit, hit: !!hit, client: { x: event.clientX, y: event.clientY } };
    } else {
      remember();
      const stroke: Stroke = { kind: "stroke", erase: tool === "erase", r: radius.brush, points: [point] };
      regions = { ...regions, items: [...regions.items, stroke] };
      gesture = { pointer: event.pointerId, stroke };
    }
    sync();
  }, listen);

  canvas.addEventListener("pointermove", (event) => {
    if (pinch?.ids.includes(event.pointerId)) {
      pinch.points.set(event.pointerId, position(event));
      const [a, b] = pinch.ids.map((id) => pinch!.points.get(id)!);
      const angle = Math.atan2(b.y - a.y, b.x - a.x), span = Math.hypot(a.x - b.x, a.y - b.y);
      const { circle, from } = pinch;
      reshape(circle, {
        x: circle.x + (a.x + b.x) / 2 - from.middle.x,
        y: circle.y + (a.y + b.y) / 2 - from.middle.y,
        r: circle.r * span / from.span,
        ...(turnable() && { a: wrap(circle.a + angle - from.angle) })
      });
      return;
    }
    if (event.pointerId !== gesture?.pointer) return;
    const point = position(event);
    if ("handle" in gesture) {
      const { handle } = gesture;
      const dx = point.x + gesture.grab.x - handle.x, dy = point.y + gesture.grab.y - handle.y;
      const r = Math.hypot(dx, dy);
      if (r >= 2) reshape(handle, { r, ...(turnable() && { a: wrap(Math.atan2(dy, dx) - HANDLE_ANGLE) }) });
      gesture.handle = selection() ?? handle;
      return;
    }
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
      if (pinch?.ids.includes(event.pointerId)) {
        pinch = null;
        sync();
        return;
      }
      if (event.pointerId !== gesture?.pointer) return;
      gesture = null;
      claimed = false;
      sync();
    }, listen);
  }

  canvas.addEventListener("zoomgesture", (event) => {
    const { first, second } = (event as CustomEvent<{ first: Point; second: Point }>).detail;
    const circle = selection();
    if (tool !== "circle" || !circle || !gesture || !("circle" in gesture) || !gesture.hit || gesture.circle.id !== circle.id) return;
    const box = canvas.getBoundingClientRect();
    const reach = Math.max(circle.r * PINCH_REACH, PINCH_MIN_REACH * cssPixel());
    const near = (client: Point) => {
      const point = at(client.x, client.y);
      return client.x >= box.left && client.x <= box.right && client.y >= box.top && client.y <= box.bottom && Math.hypot(point.x - circle.x, point.y - circle.y) <= reach;
    };
    if (!near(first) || !near(second)) return;
    claimed = true;
    event.preventDefault();
  }, listen);

  canvas.addEventListener("zoomtakeover", () => {
    gesture = null;
    pinch = null;
    claimed = false;
    if (revertible) regions = history.pop() ?? regions;
    revertible = false;
    sync();
  }, listen);
  canvas.addEventListener("zoomchange", redraw, listen);

  canvas.addEventListener("keydown", (event) => {
    if (tool !== "circle") return;
    const arrow = ARROWS[event.key];
    const circle = selection(), before = circles(regions).length;
    if (event.key === "Enter" || event.key === " ") add({ x: width / 2, y: height / 2 });
    else if (event.key === "Delete" || event.key === "Backspace") remove();
    else if (circle && (event.key in TURN_KEYS && turnable() || event.key in SIZE_KEYS)) {
      if (!event.repeat) remember();
      const turn = TURN_KEYS[event.key], size = SIZE_KEYS[event.key];
      reshape(circle, turn ? { a: wrap(circle.a + turn * TURN_STEP) } : { r: circle.r * size });
    } else if (arrow && circle) {
      if (!event.repeat) remember();
      const step = long * (event.shiftKey ? 0.05 : 0.01);
      move(circle, circle.x + arrow[0] * step, circle.y + arrow[1] * step);
    } else return;
    event.preventDefault();
    sync();
    const count = circles(regions).length;
    if (count !== before) say(`Circle ${count > before ? "added" : "removed"}. Hidden areas: ${count}`);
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
    const own = ++effects;
    effectTimer = window.setTimeout(async () => {
      const made = await engine.effect(photo, style, strength).catch((error) => {
        if (alive) say(`Couldn't draw the effect: ${errorText(error)}`);
        return null;
      });
      if (!made || !alive || own !== effects) return made?.close();
      effect?.close();
      effect = made;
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
      const faces = await detectFaces(image, (progress) => {
        if (alive && generation === clears) say(`Looking for faces… ${Math.round(progress * 100)}%`);
      });
      if (!alive) return;
      if (generation !== clears) say("You tapped Clear, so the faces weren't added.");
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
          say(`${found.length} ${found.length === 1 ? "face" : "faces"} hidden. Check that none were missed.`);
        } else say(faces.length ? "Every face found already has a circle." : "No faces found. Tap the photo to add a circle.");
      }
    } catch (error) {
      if (!alive) return;
      say(`Face search failed. Add circles by hand or try again. (${errorText(error)})`);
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
      if (requireMask && empty && !allowEmpty) throw new Error("Mark areas to hide, or choose Save without censoring.");
      await onSave(empty ? null : { mask: await canvasBlob(mask.canvas), style, strength, emoji, marks: marksOf(), baseMarks: regions.base ? baseMarks : undefined, regions, regionSize: { width, height }, baseMask: regions.base ? baseMask : null });
    } catch (error) {
      if (alive) say(`Couldn't save. Try again. (${errorText(error)})`);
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

  if (!effect) refreshEffect(0);
  renderEmojiChoices();
  const resize = new ResizeObserver(redraw);
  resize.observe(canvas);

  say(requireMask ? "The hidden areas don't fit the new crop. Mark them again before saving." : initial ? HINTS.circle : "Tap Find faces, or tap the photo to add a circle.");
  sync();

  return {
    destroy() {
      if (!alive) return;
      alive = false;
      abort.abort();
      resize.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(effectTimer);
      for (const bitmap of [photo, base, effect]) bitmap?.close();
      view.root.remove();
    }
  };
}
