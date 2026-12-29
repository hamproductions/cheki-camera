import { ownSwipes } from "./ownSwipes";

const STEP = 1.5;
const PAN = 64;
const MAX_SCALE = 8;
const TAP_ZOOM = 2.5;
const TAP_MS = 300;
const TAP_DRIFT = 30;
const MOVE_SLOP = 8;
const EPSILON = 1.001;
const LABEL = "Photo. Pinch or double-tap to zoom. Press plus or minus to zoom, arrow keys to move, 0 to fit the screen.";

type Point = { x: number; y: number };
type Down = Point & { at: number; target: EventTarget; moved: boolean };

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function attachZoom(surface: HTMLElement, { editing = false } = {}) {
  const content = surface.firstElementChild as HTMLElement;
  surface.classList.add("zoom");
  ownSwipes(surface);
  content.classList.add("zoom-content");
  surface.tabIndex = 0;
  surface.setAttribute("role", "group");
  surface.setAttribute("aria-label", LABEL);

  const pointers = new Map<number, Point>();
  let down: Down | null = null;
  let tap: (Point & { at: number }) | null = null;
  let taken = false;
  let delegated = false;
  let scale = 1;
  let x = 0;
  let y = 0;

  const apply = () => {
    const zoomed = scale > EPSILON;
    const limitX = Math.max(0, (content.offsetWidth * scale - surface.clientWidth) / 2);
    const limitY = Math.max(0, (content.offsetHeight * scale - surface.clientHeight) / 2);
    x = zoomed ? clamp(x, -limitX, limitX) : 0;
    y = zoomed ? clamp(y, -limitY, limitY) : 0;
    const transform = zoomed ? `translate(${x}px, ${y}px) scale(${scale})` : "";
    if (content.style.transform === transform) return;
    content.style.transform = transform;
    surface.toggleAttribute("data-zoomed", zoomed);
    content.querySelectorAll("canvas, svg").forEach((node) => node.dispatchEvent(new Event("zoomchange")));
  };

  const fromCenter = (clientX: number, clientY: number): Point => {
    const box = surface.getBoundingClientRect();
    return { x: clientX - box.left - box.width / 2, y: clientY - box.top - box.height / 2 };
  };

  const zoomTo = (next: number, at: Point = { x: 0, y: 0 }) => {
    const bounded = clamp(next, 1, MAX_SCALE);
    x = at.x - (at.x - x) * bounded / scale;
    y = at.y - (at.y - y) * bounded / scale;
    scale = bounded;
    apply();
  };

  const pan = (dx: number, dy: number) => {
    x += dx;
    y += dy;
    apply();
  };

  const reset = () => {
    scale = 1;
    apply();
  };

  const takeOver = (target: EventTarget) => {
    taken = true;
    tap = null;
    target.dispatchEvent(new CustomEvent("zoomtakeover", { bubbles: true }));
  };

  const gesture = () => {
    const [a, b = a] = pointers.values();
    return { center: fromCenter((a.x + b.x) / 2, (a.y + b.y) / 2), distance: Math.hypot(a.x - b.x, a.y - b.y) };
  };

  surface.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    if (event.isPrimary) {
      pointers.clear();
      taken = false;
      delegated = false;
    }
    const point = { x: event.clientX, y: event.clientY };
    pointers.set(event.pointerId, point);
    if (pointers.size > 1) {
      if (delegated) return;
      if (editing && !taken && pointers.size === 2 && down) {
        const first = pointers.values().next().value!;
        const claim = new CustomEvent("zoomgesture", { bubbles: true, cancelable: true, detail: { first, second: point } });
        down.target.dispatchEvent(claim);
        if (claim.defaultPrevented) {
          delegated = true;
          tap = null;
          return;
        }
      }
      if (!taken) takeOver(down?.target ?? event.target!);
      for (const id of pointers.keys()) surface.setPointerCapture(id);
      return event.stopPropagation();
    }
    const now = event.timeStamp;
    const double = tap && now - tap.at < TAP_MS && Math.hypot(point.x - tap.x, point.y - tap.y) < TAP_DRIFT && !(event.target as Element).closest(".handle");
    down = { ...point, at: now, target: event.target!, moved: false };
    if (!double) return;
    if (editing) takeOver(event.target!);
    taken = true;
    tap = null;
    event.stopPropagation();
    if (scale > EPSILON) reset();
    else zoomTo(TAP_ZOOM, fromCenter(point.x, point.y));
  }, true);

  surface.addEventListener("pointermove", (event) => {
    if (!pointers.has(event.pointerId)) return;
    if (delegated) {
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      return;
    }
    if (down && Math.hypot(event.clientX - down.x, event.clientY - down.y) > MOVE_SLOP) down.moved = true;
    const before = gesture();
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const after = gesture();
    if (pointers.size > 1) {
      if (before.distance && after.distance) zoomTo(scale * after.distance / before.distance, before.center);
    } else if (editing || scale <= EPSILON) {
      if (taken) event.stopPropagation();
      return;
    }
    pan(after.center.x - before.center.x, after.center.y - before.center.y);
    if (taken) event.stopPropagation();
  }, true);

  for (const type of ["pointerup", "pointercancel"] as const) {
    surface.addEventListener(type, (event) => {
      if (!pointers.delete(event.pointerId)) return;
      if (delegated) {
        tap = null;
        if (!pointers.size) delegated = false;
        return;
      }
      if (taken) return event.stopPropagation();
      tap = type === "pointerup" && down && !down.moved && event.timeStamp - down.at < TAP_MS ? { x: event.clientX, y: event.clientY, at: event.timeStamp } : null;
    }, true);
  }

  surface.addEventListener("wheel", (event) => {
    if (!editing && !event.ctrlKey && scale <= EPSILON) return;
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? surface.clientHeight : 1;
    zoomTo(scale * Math.exp(-event.deltaY * unit * (event.ctrlKey ? 0.01 : 0.002)), fromCenter(event.clientX, event.clientY));
  }, { passive: false });

  surface.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const zoom: Record<string, () => void> = {
      "+": () => zoomTo(scale * STEP),
      "=": () => zoomTo(scale * STEP),
      "-": () => zoomTo(scale / STEP),
      _: () => zoomTo(scale / STEP),
      "0": reset
    };
    const move: Record<string, () => void> = {
      ArrowLeft: () => pan(PAN, 0),
      ArrowRight: () => pan(-PAN, 0),
      ArrowUp: () => pan(0, PAN),
      ArrowDown: () => pan(0, -PAN)
    };
    const action = zoom[event.key] ?? (scale > EPSILON ? move[event.key] : undefined);
    if (!action) return;
    event.preventDefault();
    action();
  });

  new ResizeObserver(apply).observe(surface);

  return { reset, zoomBy: (ratio: number) => zoomTo(scale * ratio) };
}
