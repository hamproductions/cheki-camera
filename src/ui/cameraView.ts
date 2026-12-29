import { applyTorch, CameraChoice, describeTrack, listCameras, nextCamera, openExact, openPreferred, stopStream, supportsTorch, torchIsOn } from "../camera/device";
import { useBestSettings } from "../camera/controls";
import { loadCameraPreferences, saveCameraPreferences } from "../camera/preferences";
import { CameraState, createCameraState } from "../camera/state";
import { createStillCamera, StillCamera } from "../camera/stills";
import { engine } from "../engine/client";
import type { Quad } from "../imaging/geometry";
import type { Format, Size } from "../types";
import { createCameraFocus } from "./cameraFocus";
import { createCameraZoom } from "./cameraZoom";
import { $, errorText } from "./dom";
import { queue } from "../queue";
import { nav, Page } from "./nav";
import { sheet } from "./sheet";
import { createLivePicker, Picked } from "./livePicker";
import { captures, createShots } from "./shots";

const LIVE_SIDE = 480;
const LOG_EVERY_MS = 2000;
const VIDEO_GAP_MS = 500;
const OFF_MESSAGE = "Camera is off.";
const CAMERA_ERRORS: Record<string, string> = {
  NotAllowedError: "Camera access is blocked. Allow it in your browser's site settings, then turn the camera on. Import still works.",
  NotFoundError: "No camera found. Import photos instead.",
  NotReadableError: "Another app is using the camera. Close it, then turn the camera on.",
  OverconstrainedError: "This camera doesn't work with the app. Import photos instead."
};

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const dimensions = ({ width, height }: Size) => `${width}×${height}`;
const nextFrame = (video: HTMLVideoElement) => new Promise((resolve) => "requestVideoFrameCallback" in video ? video.requestVideoFrameCallback(resolve) : requestAnimationFrame(resolve));

export function createCameraView() {
  const video = $<HTMLVideoElement>("video");
  const outline = $<SVGPolygonElement>("live-outline");
  const overlay = $<SVGSVGElement>("live-overlay");
  const shutter = $<HTMLButtonElement>("shutter");
  const startButton = $<HTMLButtonElement>("camera-start");
  let stream: MediaStream | null = null;
  let session = 0;
  let liveRun = 0;
  let torchQueue: Promise<unknown> = Promise.resolve();
  let flight: Promise<unknown> = Promise.resolve();
  let seen: { quad: Quad; frame: Size } | null = null;
  const zoom = createCameraZoom();
  const preferences = loadCameraPreferences();
  let wanted = preferences.use;
  const state = createCameraState(preferences.live);
  const cameraView = $("camera-view");
  const chrome = (selector: string, block: string, inline: string) => new ResizeObserver(([entry]) => {
    cameraView.style.setProperty(block, `${entry.borderBoxSize[0].blockSize}px`);
    cameraView.style.setProperty(inline, `${entry.borderBoxSize[0].inlineSize}px`);
  }).observe(cameraView.querySelector(selector)!);
  chrome(".camera-bar", "--camera-top", "--camera-left");
  chrome(".camera-controls", "--camera-bottom", "--camera-right");
  const remember = (patch: Partial<typeof preferences>) => saveCameraPreferences(Object.assign(preferences, patch));
  const videoTrack = () => stream?.getVideoTracks()[0];
  const focus = createCameraFocus(() => !!stream);
  let still: StillCamera | null = null;
  const shots = createShots((size) => { $("camera-photo-size").textContent = dimensions(size); });
  captures.subscribe(() => shutter.classList.toggle("busy", captures.get().count > 0));
  let closed: Promise<unknown> = Promise.resolve();
  let format: Format | undefined;
  const typePage: Page = { sheet: sheet("capture-sheet") };
  const choices = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-capture]"));
  const choose = (chosen: string) => {
    format = chosen === "auto" ? undefined : chosen as Format;
    choices.forEach((choice) => choice.setAttribute("aria-pressed", String(choice.dataset.capture === chosen)));
    $("capture-type").firstElementChild!.textContent = `Print type: ${chosen[0].toUpperCase()}${chosen.slice(1)}`;
  };
  $("capture-type").addEventListener("click", () => nav.open(typePage));
  for (const choice of choices) choice.addEventListener("click", () => {
    choose(choice.dataset.capture!);
    picker.clear();
    nav.back();
  });
  choose("auto");

  const showShutter = (live: boolean) => {
    shutter.disabled = !live;
    startButton.hidden = live;
  };

  const clearOutline = () => {
    $("live-status").textContent = "";
    outline.setAttribute("points", "");
    seen = null;
    picker.clear();
  };

  const stopLive = (liveStatus: CameraState["liveStatus"] = "off") => {
    liveRun++;
    clearOutline();
    state.set({ liveStatus });
  };

  const showOff = (message: string, error = "") => {
    $("camera-off").hidden = false;
    $("camera-message").textContent = message;
    startButton.disabled = false;
    showShutter(false);
    clearOutline();
    state.set({ status: error ? "error" : "off", error, torch: false, torchSupported: false, canSwitch: false, facing: null, deviceId: null });
  };

  const release = () => {
    session++;
    stopLive();
    zoom.detach();
    focus.reset();
    const closing = stream;
    if (closing) closed = shots.drained().then(() => stopStream(closing));
    stream = null;
    still = null;
    const clear = () => { if (video.srcObject === closing) video.srcObject = null; };
    const last = shots.grabbing();
    if (last) void last.then(clear);
    else clear();
    showOff(OFF_MESSAGE);
  };

  const watch = async (own: number) => {
    const status = $("live-status");
    const show = (liveStatus: CameraState["liveStatus"], text: string) => {
      if (status.textContent !== text) status.textContent = text;
      state.set({ liveStatus });
    };
    show("loading", "Getting the outline ready…");
    let updates = 0;
    let since = performance.now();
    try {
      await engine.warmLive(format);
      while (own === liveRun) {
        await flight.catch(() => undefined);
        if (own !== liveRun) return;
        if (video.readyState < 2 || !video.videoWidth) {
          outline.setAttribute("points", "");
          picker.clear();
          show("loading", "");
          await delay(VIDEO_GAP_MS);
          continue;
        }
        const upcoming = nextFrame(video);
        const scale = Math.min(1, LIVE_SIDE / Math.max(video.videoWidth, video.videoHeight));
        const frame = await createImageBitmap(video, { resizeWidth: Math.round(video.videoWidth * scale), resizeHeight: Math.round(video.videoHeight * scale) });
        if (own !== liveRun) return frame.close();
        const request = engine.live(frame, format, queue.working());
        flight = request;
        const { quad, prints = [], format: detected, imageSize, ms } = await request;
        if (own !== liveRun) return;
        overlay.setAttribute("viewBox", `0 0 ${imageSize.width} ${imageSize.height}`);
        outline.setAttribute("points", quad?.map((p) => `${p.x},${p.y}`).join(" ") ?? "");
        seen = quad && { quad, frame: imageSize };
        picker.update(prints, imageSize, detected);
        if (prints.length > 1) show("found", `${prints.length} prints in view. Tap to select.`);
        else if (quad) show("found", "Print in view");
        else show("searching", "No print in view");
        updates++;
        const elapsed = performance.now() - since;
        if (elapsed >= LOG_EVERY_MS) {
          console.info(`[live] ${(updates * 1000 / elapsed).toFixed(1)} outline updates/s, last ${ms.toFixed(1)} ms`);
          updates = 0;
          since = performance.now();
        }
        await upcoming;
      }
    } catch (error) {
      if (own !== liveRun) return;
      console.warn("Live outline failed", error);
      clearOutline();
      show("failed", "Can't show the outline. You can still take photos.");
    }
  };

  const startLive = () => {
    stopLive();
    if (preferences.live && state.get().status === "on") watch(liveRun);
  };

  const setLive = (enabled: boolean) => {
    remember({ live: enabled });
    state.set({ live: enabled });
    if (!enabled) stopLive();
    else if (["off", "failed"].includes(state.get().liveStatus)) startLive();
  };

  const setTorch = (enabled: boolean) => {
    const own = session;
    const result = torchQueue.then(async () => {
      if (own !== session) return;
      const track = videoTrack();
      if (!track || !state.get().torchSupported) {
        if (enabled) throw new Error("The flash can't be used with this camera.");
        return remember({ torch: false });
      }
      try {
        await applyTorch(track, enabled);
      } catch (error) {
        if (own !== session) return;
        state.set({ torch: torchIsOn(track) === true });
        throw error;
      }
      if (own !== session) return;
      remember({ torch: enabled });
      state.set({ torch: enabled });
    });
    torchQueue = result.catch(() => {});
    return result;
  };

  const start = async (target?: CameraChoice) => {
    release();
    const own = session;
    wanted = true;
    const fail = (message: string, error: unknown) => {
      release();
      wanted = false;
      showOff(message, message);
      return { error };
    };
    if (!navigator.mediaDevices?.getUserMedia) {
      const message = "The camera only works on a secure page (https://). Import photos instead.";
      return fail(message, new Error(message));
    }
    state.set({ status: "starting", error: "" });
    startButton.disabled = true;
    $("camera-message").textContent = "Waiting for camera access…";
    try {
      const permission = await navigator.permissions?.query({ name: "camera" as PermissionName }).catch(() => null);
      if (own !== session) return;
      if (permission?.state === "denied") throw new DOMException("Camera access is blocked", "NotAllowedError");
      await closed;
      if (own !== session) return;
      const opened = await (target ? openExact(target) : openPreferred(preferences));
      if (own !== session) return stopStream(opened);
      stream = opened;
      video.srcObject = opened;
      const track = opened.getVideoTracks()[0];
      track.addEventListener("ended", () => { if (own === session) release(); });
      await video.play();
      if (own !== session) return;
      await useBestSettings(track);
      if (own !== session) return;
      still = createStillCamera(track);
      $("camera-preview-size").textContent = dimensions({ width: video.videoWidth, height: video.videoHeight });
      $("camera-photo-size").textContent = still ? "Reading…" : "Same as preview";
      still?.size().then((size) => {
        if (own === session) $("camera-photo-size").textContent = size ? `Up to ${dimensions(size)}` : "Unknown";
      });
      $("camera-off").hidden = true;
      showShutter(true);
      zoom.attach(track);
      if (document.activeElement === document.body || document.activeElement === startButton) shutter.focus({ preventScroll: true });
      state.set({ status: "on", torchSupported: supportsTorch(track), ...describeTrack(track) });
      startLive();
      if (preferences.torch && state.get().torchSupported) setTorch(true).catch((error) => console.warn("Could not restore the flash", error));
      const cameras = await listCameras();
      if (own !== session) return;
      state.set({ canSwitch: !!nextCamera(cameras, track) });
    } catch (error) {
      if (own !== session) return;
      const name = error instanceof DOMException || error instanceof Error ? error.name : "";
      return fail(CAMERA_ERRORS[name] ?? `Couldn't start the camera. Try again, or import photos. (${errorText(error)})`, error);
    }
  };

  const switchCamera = async () => {
    const track = videoTrack();
    if (!track || state.get().status !== "on" || state.get().switching) return;
    const own = session;
    state.set({ switching: true });
    try {
      const cameras = await listCameras();
      if (own !== session) return;
      const target = nextCamera(cameras, track);
      if (!target) throw new Error("No other camera found.");
      const previous = describeTrack(track);
      const failure = await start(target);
      if (failure) {
        await start(previous.deviceId || previous.facing ? previous : undefined);
        throw failure.error;
      }
      const current = videoTrack();
      if (current) remember(describeTrack(current));
    } finally {
      state.set({ switching: false });
    }
  };

  const snap = (picked?: Picked) => {
    const viewfinder = $("viewfinder");
    viewfinder.classList.add("captured");
    setTimeout(() => viewfinder.classList.remove("captured"), 120);
    if (!stream || !video.videoWidth) return;
    const inVideo = (quad: Quad, frame: Size) => quad.map((point) => ({ x: point.x * video.videoWidth / frame.width, y: point.y * video.videoHeight / frame.height })) as Quad;
    const quads = picked?.quads.map((quad) => inVideo(quad, picked.frame));
    const target = !picked && seen ? inVideo(seen.quad, seen.frame) : null;
    shots.take({ still, video, view: zoom.crop(), target, live: preferences.live, quads, format: picked?.format ?? format, flash: state.get().torch });
  };
  const picker = createLivePicker(snap);

  shutter.addEventListener("click", () => snap());
  startButton.addEventListener("click", () => {
    remember({ use: true });
    start();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) release();
    else if (wanted && !$("camera-view").hidden) start();
  });
  window.addEventListener("pagehide", release);
  showOff(OFF_MESSAGE);
  if (preferences.live) engine.warmLive().catch((error) => console.warn("Live warm-up failed", error));

  return {
    format: () => format,
    pause: () => { if (stream || state.get().status === "starting") release(); },
    resume: () => { if (wanted) start(); },
    used: () => preferences.use,
    /** Turned off in Settings it stays off until it is turned on there or on the camera page. */
    use: (on: boolean) => {
      wanted = on;
      remember({ use: on });
    },
    setLive,
    setTorch,
    switchCamera,
    getState: state.get,
    subscribe: state.subscribe
  };
}
