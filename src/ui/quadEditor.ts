import { isConvexQuad, Point, Quad } from "../imaging/geometry";
import { pickPrint } from "../imaging/pickPrint";
import type { Size } from "../types";
import { $, notify } from "./dom";
import { createPrintOutlines } from "./printOutlines";

const CORNERS = ["Top left", "Top right", "Bottom right", "Bottom left"];
const SVG = "http://www.w3.org/2000/svg";
const DOT_RADIUS = 12;
const HIT_RADIUS = 24;
const KEY_STEP = 0.004;
const LOUPE_ZOOM = 2.5;
const LOUPE_CENTER = 53;
const TOUCH_GAIN = 0.45;

type Multi = { prints: Quad[]; selected: (print: Quad) => boolean; toggle: (print: Quad) => void };
type View = { photo: string; url: string; size: Size; quad: Quad; candidates: Quad[]; multi?: Multi };

const points = (quad: Quad) => quad.map((p) => `${p.x},${p.y}`).join(" ");
const scaleOf = (matrix: DOMMatrix | null | undefined) => matrix ? Math.hypot(matrix.a, matrix.b) : 1;
const turned = ([x, y]: number[], turns: number): number[] => turns ? turned([y, -x], turns - 1) : [x, y];

export function createQuadEditor(onCommit: (quad: Quad) => void) {
  const image = $<HTMLImageElement>("source-image");
  const overlay = $<SVGSVGElement>("quad-overlay");
  const outline = $<SVGPolygonElement>("quad-outline");
  const shade = $<SVGPathElement>("quad-shade");
  const others = $<SVGGElement>("quad-candidates");
  const loupe = $("loupe");
  let view: View | null = null;
  let quad: Quad | null = null;
  let dragging: number | null = null;
  let picked: Quad | null = null;
  let keyboard = false;
  let drag: { pointer: number; origin: Point; corner: Point; gain: number } | null = null;
  let pending: Point | null = null;
  let frame = 0;

  image.draggable = false;
  for (const type of ["contextmenu", "dragstart", "selectstart"]) {
    $("corners-stage").addEventListener(type, (event) => event.preventDefault());
  }

  const outlines = createPrintOutlines($<SVGGElement>("quad-prints"), (print) => view?.multi?.toggle(print));

  const handles = CORNERS.map((name, index) => {
    const handle = document.createElementNS(SVG, "g");
    handle.setAttribute("class", "handle");
    handle.setAttribute("tabindex", "0");
    handle.setAttribute("role", "button");
    handle.setAttribute("aria-label", `${name} corner. Use arrow keys to move.`);
    handle.dataset.index = String(index);
    for (const className of ["handle-hit", "handle-dot"]) {
      const circle = document.createElementNS(SVG, "circle");
      circle.setAttribute("class", className);
      handle.append(circle);
    }
    overlay.append(handle);
    return handle;
  });

  const draw = () => {
    if (!quad || !view) return;
    const scale = scaleOf(overlay.getScreenCTM()) || 1;
    const { width, height } = view.size;
    outline.setAttribute("points", points(quad));
    shade.setAttribute("d", `M0 0H${width}V${height}H0Z M${points(quad)}Z`);
    handles.forEach((handle, index) => {
      const [hit, dot] = handle.children;
      for (const circle of [hit, dot]) {
        circle.setAttribute("cx", String(quad![index].x));
        circle.setAttribute("cy", String(quad![index].y));
      }
      hit.setAttribute("r", String(HIT_RADIUS / scale));
      dot.setAttribute("r", String(DOT_RADIUS / scale));
    });
    outlines.draw();
  };

  const drawCandidates = () => {
    const current = view && points(view.quad);
    others.replaceChildren(...(view?.multi ? [] : view?.candidates ?? []).filter((candidate) => points(candidate) !== current).map((candidate) => {
      const polygon = document.createElementNS(SVG, "polygon");
      polygon.setAttribute("points", points(candidate));
      return polygon;
    }));
  };

  const magnify = (index: number) => {
    const matrix = overlay.getScreenCTM();
    if (!view || !quad || !matrix) return;
    const { x, y } = quad[index];
    const scale = scaleOf(matrix) * LOUPE_ZOOM;
    const onRight = x > view.size.width / 2;
    loupe.hidden = false;
    loupe.style.left = onRight ? "0" : "auto";
    loupe.style.right = onRight ? "auto" : "0";
    loupe.style.backgroundImage = `url("${view.url}")`;
    loupe.style.backgroundSize = `${view.size.width * scale}px ${view.size.height * scale}px`;
    loupe.style.backgroundPosition = `${LOUPE_CENTER - x * scale}px ${LOUPE_CENTER - y * scale}px`;
  };

  const clamp = ({ x, y }: Point) => ({ x: Math.max(0, Math.min(view!.size.width, x)), y: Math.max(0, Math.min(view!.size.height, y)) });
  const move = (index: number, point: Point) => {
    quad = quad!.map((p, i) => i === index ? clamp(point) : p) as Quad;
    draw();
    magnify(index);
  };
  const local = (event: PointerEvent) => {
    const matrix = overlay.getScreenCTM()!.inverse();
    const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix);
    return { x, y };
  };
  const flush = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    if (pending && dragging !== null) move(dragging, pending);
    pending = null;
  };
  const commit = () => {
    loupe.hidden = true;
    if (!view || !quad || JSON.stringify(quad) === JSON.stringify(view.quad)) return;
    if (!isConvexQuad(quad)) {
      quad = view.quad;
      draw();
      notify("Corners can't cross. Drag them back into a four-sided shape.");
      return;
    }
    onCommit(quad);
  };
  const indexOf = (target: EventTarget | null) => (target as Element | null)?.closest<SVGGElement>(".handle")?.dataset.index;

  overlay.addEventListener("pointerdown", (event) => {
    if (!view) return;
    const index = indexOf(event.target);
    if (index === undefined) {
      const point = local(event);
      if (quad && pickPrint(point, [quad])) return;
      picked = view.multi ? null : pickPrint(point, view.candidates);
      return;
    }
    event.preventDefault();
    dragging = Number(index);
    drag = { pointer: event.pointerId, origin: local(event), corner: { ...quad![dragging] }, gain: event.pointerType === "touch" ? TOUCH_GAIN : 1 };
    overlay.setPointerCapture(event.pointerId);
    magnify(dragging);
  });
  overlay.addEventListener("pointermove", (event) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    const point = local(event);
    pending = { x: drag.corner.x + (point.x - drag.origin.x) * drag.gain, y: drag.corner.y + (point.y - drag.origin.y) * drag.gain };
    if (!frame) frame = requestAnimationFrame(flush);
  });
  for (const type of ["pointerup", "pointercancel"] as const) {
    overlay.addEventListener(type, (event) => {
      if (drag && event.pointerId !== drag.pointer) return;
      if (picked && type === "pointerup") {
        quad = picked;
        draw();
        commit();
      }
      picked = null;
      if (dragging === null) return;
      flush();
      drag = null;
      dragging = null;
      commit();
    });
  }
  overlay.addEventListener("zoomtakeover", () => {
    picked = null;
    if (dragging === null || !view) return;
    cancelAnimationFrame(frame);
    frame = 0;
    pending = null;
    drag = null;
    dragging = null;
    quad = view.quad;
    loupe.hidden = true;
    draw();
  });
  overlay.addEventListener("zoomchange", draw);
  overlay.addEventListener("keydown", (event) => {
    const index = indexOf(event.target);
    if (index === undefined || !quad || !view) return;
    const step = Math.max(view.size.width, view.size.height) * KEY_STEP * (event.shiftKey ? 5 : 1);
    const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
    if (!delta) return;
    event.preventDefault();
    keyboard = true;
    const point = quad[Number(index)];
    const [dx, dy] = turned(delta, Number($("corners-stage").dataset.turns ?? 0));
    move(Number(index), { x: point.x + dx, y: point.y + dy });
  });
  overlay.addEventListener("keyup", (event) => {
    if (event.key.startsWith("Arrow")) {
      keyboard = false;
      commit();
    }
  });
  overlay.addEventListener("focusout", () => {
    if (!keyboard) return;
    keyboard = false;
    commit();
  });
  new ResizeObserver(draw).observe(overlay);

  return {
    show: (next: View | null, url: string) => {
      if (!url) image.removeAttribute("src");
      else if (image.getAttribute("src") !== url) image.src = url;
      overlay.toggleAttribute("hidden", !next);
      if ((dragging !== null || keyboard) && view && next && view.photo === next.photo) {
        view.url = next.url;
        return;
      }
      keyboard = false;
      view = next;
      if (!next) {
        loupe.hidden = true;
        return;
      }
      quad = next.quad;
      overlay.setAttribute("viewBox", `0 0 ${next.size.width} ${next.size.height}`);
      overlay.classList.toggle("multi", !!next.multi);
      outlines.show(next.multi?.prints ?? [], next.multi?.selected ?? (() => false));
      drawCandidates();
      draw();
    }
  };
}
