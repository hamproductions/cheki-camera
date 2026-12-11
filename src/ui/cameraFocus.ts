import { focusAt, supportsPointFocus } from "../camera/controls";
import type { Quad } from "../imaging/geometry";
import type { Size } from "../types";
import { $ } from "./dom";

const TAP_HOLD_MS = 5000;
const LOCK_GAP_MS = 1000;
const LOCK_MOVE = 0.1;
const TAP_DRIFT = 12;

export function createCameraFocus(current: () => MediaStreamTrack | undefined) {
  const video = $<HTMLVideoElement>("video");
  const viewfinder = $("viewfinder");
  const ring = $("focus-ring");
  let down: { x: number; y: number } | null = null;
  let tappedAt = -Infinity;
  let lockedAt = 0;
  let locked = { x: -1, y: -1 };
  let resume = 0;

  const apply = (point: { x: number; y: number }, mode: "single-shot" | "continuous") => {
    const track = current();
    if (!track || !supportsPointFocus(track)) return;
    focusAt(track, point, mode)
      .then(() => console.info(`[focus] ${mode} at ${point.x.toFixed(2)},${point.y.toFixed(2)}`, JSON.stringify(track.getSettings())))
      .catch((error) => console.warn("Could not focus there", error));
  };

  viewfinder.addEventListener("pointerdown", (event) => {
    down = event.isPrimary && !(event.target as Element).closest("button, .print") ? { x: event.clientX, y: event.clientY } : null;
  });
  viewfinder.addEventListener("pointerup", (event) => {
    const start = down;
    down = null;
    if (!start || !event.isPrimary || !current() || Math.hypot(event.clientX - start.x, event.clientY - start.y) > TAP_DRIFT) return;
    const box = video.getBoundingClientRect();
    const fit = Math.min(box.width / video.videoWidth, box.height / video.videoHeight);
    const point = {
      x: (event.clientX - box.left - (box.width - video.videoWidth * fit) / 2) / (video.videoWidth * fit),
      y: (event.clientY - box.top - (box.height - video.videoHeight * fit) / 2) / (video.videoHeight * fit)
    };
    if (!(point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1)) return;
    const area = viewfinder.getBoundingClientRect();
    ring.style.left = `${event.clientX - area.left}px`;
    ring.style.top = `${event.clientY - area.top}px`;
    ring.hidden = true;
    void ring.offsetWidth;
    ring.hidden = false;
    tappedAt = performance.now();
    apply(point, "single-shot");
    clearTimeout(resume);
    resume = window.setTimeout(() => apply(point, "continuous"), TAP_HOLD_MS);
  });
  ring.addEventListener("animationend", () => { ring.hidden = true; });

  return {
    lock: (quad: Quad, frame: Size) => {
      const now = performance.now();
      if (now - tappedAt < TAP_HOLD_MS || now - lockedAt < LOCK_GAP_MS) return;
      const point = {
        x: quad.reduce((sum, corner) => sum + corner.x, 0) / quad.length / frame.width,
        y: quad.reduce((sum, corner) => sum + corner.y, 0) / quad.length / frame.height
      };
      if (Math.hypot(point.x - locked.x, point.y - locked.y) < LOCK_MOVE) return;
      locked = point;
      lockedAt = now;
      apply(point, "continuous");
    },
    reset: () => {
      clearTimeout(resume);
      tappedAt = -Infinity;
      locked = { x: -1, y: -1 };
      ring.hidden = true;
    }
  };
}
