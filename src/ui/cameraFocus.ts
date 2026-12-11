import { $ } from "./dom";

const TAP_DRIFT = 12;

export function createCameraFocus(active: () => boolean) {
  const viewfinder = $("viewfinder");
  const ring = $("focus-ring");
  let down: { x: number; y: number } | null = null;

  viewfinder.addEventListener("pointerdown", (event) => {
    down = event.isPrimary && !(event.target as Element).closest("button, .print") ? { x: event.clientX, y: event.clientY } : null;
  });
  viewfinder.addEventListener("pointerup", (event) => {
    const start = down;
    down = null;
    if (!start || !event.isPrimary || !active() || Math.hypot(event.clientX - start.x, event.clientY - start.y) > TAP_DRIFT) return;
    const area = viewfinder.getBoundingClientRect();
    ring.style.left = `${event.clientX - area.left}px`;
    ring.style.top = `${event.clientY - area.top}px`;
    ring.hidden = true;
    void ring.offsetWidth;
    ring.hidden = false;
  });
  ring.addEventListener("animationend", () => { ring.hidden = true; });

  return { reset: () => { ring.hidden = true; } };
}
