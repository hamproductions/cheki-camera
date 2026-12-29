import { applyAdvanced, capabilities } from "../camera/controls";
import { $ } from "./dom";
import { ownSwipes } from "./ownSwipes";
import { onPinch } from "./pinch";

const MAX_DIGITAL = 5;
const READOUT_MS = 1200;
const TAP_MS = 300;
const TAP_DRIFT = 30;
const QUICK = 2;
const CONFIRM_MS = 1000;
const LATE_MS = 2000;
const POLL_MS = 50;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const zoomOf = (track: MediaStreamTrack) => (track.getSettings() as { zoom?: number }).zoom;

async function eventually(test: () => boolean, limit: number) {
  const deadline = performance.now() + limit;
  while (!test() && performance.now() < deadline) await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  return test();
}

export function createCameraZoom() {
  const video = $<HTMLVideoElement>("video");
  const overlay = $<SVGSVGElement>("live-overlay");
  const viewfinder = $("viewfinder");
  const readout = $("camera-zoom");
  const chips = $("zoom-chips");
  const quick = Array.from(chips.querySelectorAll<HTMLButtonElement>("[data-zoom]"));
  let track: MediaStreamTrack | null = null;
  let hardware: { min: number; max: number; step?: number; base: number } | null = null;
  let unresponsive = false;
  let wanted = 1;
  let optical = 1;
  let digital = 1;
  let latest = 0;
  let hideTimer = 0;

  const draw = () => {
    chips.hidden = !hardware || hardware.max / hardware.base < QUICK;
    for (const chip of quick) chip.setAttribute("aria-pressed", String(Math.abs(optical * digital - Number(chip.dataset.zoom)) < 0.05));
    video.style.transform = overlay.style.transform = digital > 1 ? `scale(${digital})` : "";
  };

  const show = () => {
    const level = optical * digital;
    readout.textContent = `${level.toFixed(1)}× ${hardware && !unresponsive ? "camera" : "digital"} zoom`;
    readout.hidden = false;
    clearTimeout(hideTimer);
    if (Math.abs(level - 1) < 0.05) hideTimer = window.setTimeout(() => { readout.hidden = true; }, READOUT_MS);
  };

  const scaleDigitally = () => {
    digital = clamp(wanted / optical, 1, MAX_DIGITAL);
    draw();
    show();
  };

  const set = (next: number) => {
    const target = track;
    if (!target) return;
    if (!hardware || unresponsive) {
      if (hardware) optical = (zoomOf(target) ?? hardware.base) / hardware.base;
      wanted = clamp(next, optical, optical * MAX_DIGITAL);
      return scaleDigitally();
    }
    const { min, max, step, base } = hardware;
    wanted = clamp(next, min / base, max / base);
    const value = step ? clamp(min + Math.round((base * wanted - min) / step) * step, min, max) : base * wanted;
    const own = ++latest;
    const reached = () => Math.abs((zoomOf(target) ?? NaN) - value) <= (step ?? 0.1) / 2 + 1e-6;
    const read = () => { optical = (zoomOf(target) ?? base) / base; };
    applyAdvanced(target, "zoom", { zoom: value }).then(() => eventually(reached, CONFIRM_MS), (error) => {
      console.warn("Camera zoom request failed", error);
      return reached();
    }).then((confirmed) => {
      if (track !== target) return;
      if (confirmed) {
        read();
        digital = 1;
        draw();
        return show();
      }
      if (own !== latest) return;
      console.warn(`Camera zoom not confirmed (asked ${value}, reads ${zoomOf(target)}), using digital zoom`);
      unresponsive = true;
      read();
      scaleDigitally();
      setTimeout(() => {
        if (track !== target) return;
        read();
        scaleDigitally();
      }, LATE_MS);
    });
  };

  const reset = () => {
    track = null;
    hardware = null;
    unresponsive = false;
    wanted = optical = digital = 1;
    readout.hidden = true;
    draw();
  };

  let tap: { x: number; y: number; at: number } | null = null;
  let multi = false;

  ownSwipes(viewfinder);
  onPinch(viewfinder, (ratio) => set(wanted * ratio));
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
      const current = zoomOf(next);
      if (!range || !current || range.max <= range.min) return;
      const base = clamp(1, range.min, range.max);
      hardware = { min: range.min, max: range.max, step: range.step, base };
      wanted = optical = current / base;
      draw();
    },
    detach: reset,
    crop: () => {
      const { videoWidth, videoHeight } = video;
      if (digital === 1) return { x: 0, y: 0, width: videoWidth, height: videoHeight };
      const fit = Math.min(viewfinder.clientWidth / videoWidth, viewfinder.clientHeight / videoHeight) * digital;
      const width = Math.round(videoWidth * Math.min(1, viewfinder.clientWidth / (videoWidth * fit)));
      const height = Math.round(videoHeight * Math.min(1, viewfinder.clientHeight / (videoHeight * fit)));
      return { x: (videoWidth - width) / 2, y: (videoHeight - height) / 2, width, height };
    }
  };
}
