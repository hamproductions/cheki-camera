import { applyAdvanced, capabilities } from "../camera/controls";
import { $ } from "./dom";
import { onPinch } from "./pinch";

const MAX_DIGITAL = 5;
const READOUT_MS = 1200;
const TAP_MS = 300;
const TAP_DRIFT = 30;
const QUICK = 2;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function createCameraZoom() {
  const video = $<HTMLVideoElement>("video");
  const overlay = $<SVGSVGElement>("live-overlay");
  const viewfinder = $("viewfinder");
  const readout = $("camera-zoom");
  const chips = $("zoom-chips");
  const quick = Array.from(chips.querySelectorAll<HTMLButtonElement>("[data-zoom]"));
  let track: MediaStreamTrack | null = null;
  let hardware: { min: number; max: number; step?: number; base: number } | null = null;
  let level = 1;
  let hideTimer = 0;

  const draw = () => {
    chips.hidden = !hardware || hardware.max / hardware.base < QUICK;
    for (const chip of quick) chip.setAttribute("aria-pressed", String(Math.abs(level - Number(chip.dataset.zoom)) < 0.05));
    video.style.transform = overlay.style.transform = !hardware && level > 1 ? `scale(${level})` : "";
  };

  const show = () => {
    readout.textContent = `${level.toFixed(1)}× ${hardware ? "camera" : "digital"} zoom`;
    readout.hidden = false;
    clearTimeout(hideTimer);
    if (Math.abs(level - 1) < 0.05) hideTimer = window.setTimeout(() => { readout.hidden = true; }, READOUT_MS);
  };

  const set = (next: number) => {
    const target = track;
    if (!target) return;
    if (!hardware) level = clamp(next, 1, MAX_DIGITAL);
    else {
      const { min, max, step, base } = hardware;
      level = clamp(next, min / base, max / base);
      const wanted = base * level;
      const zoom = step ? clamp(min + Math.round((wanted - min) / step) * step, min, max) : wanted;
      applyAdvanced(target, { zoom }).catch((error) => {
        console.warn("Camera zoom failed, using digital zoom", error);
        if (track !== target) return;
        hardware = null;
        level = clamp(level, 1, MAX_DIGITAL);
        draw();
        show();
      });
    }
    draw();
    show();
  };

  const reset = () => {
    track = null;
    hardware = null;
    level = 1;
    readout.hidden = true;
    draw();
  };

  let tap: { x: number; y: number; at: number } | null = null;
  let multi = false;

  onPinch(viewfinder, (ratio) => set(level * ratio));
  for (const chip of quick) chip.addEventListener("click", () => set(Number(chip.dataset.zoom)));
  viewfinder.addEventListener("pointerdown", (event) => {
    multi = !event.isPrimary;
    if (multi) tap = null;
  });
  viewfinder.addEventListener("pointerup", (event) => {
    if (multi || !event.isPrimary || (event.target as Element).closest("button, .print")) return;
    const double = tap && event.timeStamp - tap.at < TAP_MS && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) < TAP_DRIFT;
    tap = double ? null : { x: event.clientX, y: event.clientY, at: event.timeStamp };
    if (double) set(1);
  });

  return {
    attach: (next: MediaStreamTrack) => {
      reset();
      track = next;
      const range = capabilities(next).zoom;
      const current = (next.getSettings() as { zoom?: number }).zoom;
      if (!range || !current || range.max <= range.min) return;
      const base = clamp(1, range.min, range.max);
      hardware = { min: range.min, max: range.max, step: range.step, base };
      level = current / base;
      draw();
    },
    detach: reset,
    crop: () => {
      const { videoWidth, videoHeight } = video;
      if (hardware || level === 1) return { x: 0, y: 0, width: videoWidth, height: videoHeight };
      const fit = Math.min(viewfinder.clientWidth / videoWidth, viewfinder.clientHeight / videoHeight) * level;
      const width = Math.round(videoWidth * Math.min(1, viewfinder.clientWidth / (videoWidth * fit)));
      const height = Math.round(videoHeight * Math.min(1, viewfinder.clientHeight / (videoHeight * fit)));
      return { x: (videoWidth - width) / 2, y: (videoHeight - height) / 2, width, height };
    }
  };
}
