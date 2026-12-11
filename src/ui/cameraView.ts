import { applyTorch, CameraChoice, describeTrack, listCameras, nextCamera, openExact, openPreferred, stopStream, supportsTorch, torchIsOn } from "../camera/device";
import { loadCameraPreferences, saveCameraPreferences } from "../camera/preferences";
import { CameraState, createCameraState } from "../camera/state";
import { engine } from "../engine/client";
import { addPhotos, queue } from "../queue";
import type { Quad } from "../imaging/geometry";
import type { Format } from "../types";
import { createCameraZoom } from "./cameraZoom";
import { $, errorText, notify } from "./dom";
import { createLivePicker, Picked } from "./livePicker";
import { keepUnsaved } from "./unsaved";

const LIVE_SIDE = 480;
const LOG_EVERY_MS = 2000;
const BUSY_GAP_MS = 500;
const OFF_MESSAGE = "Camera is off.";
const CAMERA_ERRORS: Record<string, string> = {
  NotAllowedError: "Camera access is blocked. Allow it in your browser's site settings, then turn the camera on. Import still works.",
  NotFoundError: "No camera found. Import photos instead.",
  NotReadableError: "Another app is using the camera. Close it, then turn the camera on.",
  OverconstrainedError: "This camera can't provide a usable picture. Import photos instead."
};

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const painted = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
const nextFrame = (video: HTMLVideoElement) => new Promise((resolve) => "requestVideoFrameCallback" in video ? video.requestVideoFrameCallback(resolve) : requestAnimationFrame(resolve));

export function createCameraView() {
  const video = $<HTMLVideoElement>("video");
  const outline = $<SVGPolygonElement>("live-outline");
  const overlay = $<SVGSVGElement>("live-overlay");
  const shutter = $<HTMLButtonElement>("shutter");
  const startButton = $<HTMLButtonElement>("camera-start");
  const stopButton = $<HTMLButtonElement>("camera-stop");
  let stream: MediaStream | null = null;
  let session = 0;
  let liveRun = 0;
  let wanted = true;
  let torchQueue: Promise<unknown> = Promise.resolve();
  const zoom = createCameraZoom();
  const preferences = loadCameraPreferences();
  const state = createCameraState(preferences.live);
  const remember = (patch: Partial<typeof preferences>) => saveCameraPreferences(Object.assign(preferences, patch));
  const videoTrack = () => stream?.getVideoTracks()[0];
  let format: Format | undefined;
  const choices = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-capture]"));
  for (const choice of choices) choice.addEventListener("click", () => {
    format = choice.dataset.capture === "auto" ? undefined : choice.dataset.capture as Format;
    choices.forEach((other) => other.setAttribute("aria-pressed", String(other === choice)));
    picker.clear();
  });

  const showShutter = (live: boolean) => {
    shutter.disabled = !live;
    startButton.hidden = live;
    stopButton.hidden = !live;
  };

  const clearOutline = () => {
    $("live-status").textContent = "";
    outline.setAttribute("points", "");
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
    if (stream) stopStream(stream);
    stream = null;
    video.srcObject = null;
    showOff(OFF_MESSAGE);
  };

  const watch = async (own: number) => {
    const status = $("live-status");
    const show = (liveStatus: CameraState["liveStatus"], text: string) => {
      if (status.textContent !== text) status.textContent = text;
      state.set({ liveStatus });
    };
    show("loading", "Loading outline model…");
    let updates = 0;
    let since = performance.now();
    try {
      await engine.warm();
      while (own === liveRun) {
        if (queue.busy() || video.readyState < 2 || !video.videoWidth) {
          outline.setAttribute("points", "");
          picker.clear();
          if (queue.busy()) show("paused", "Outline paused while shots process");
          else show("loading", "");
          await delay(BUSY_GAP_MS);
          continue;
        }
        const upcoming = nextFrame(video);
        const scale = Math.min(1, LIVE_SIDE / Math.max(video.videoWidth, video.videoHeight));
        const frame = await createImageBitmap(video, { resizeWidth: Math.round(video.videoWidth * scale), resizeHeight: Math.round(video.videoHeight * scale) });
        if (own !== liveRun) return frame.close();
        const { quad, prints = [], format: detected, imageSize, ms } = await engine.live(frame, format);
        if (own !== liveRun) return;
        overlay.setAttribute("viewBox", `0 0 ${imageSize.width} ${imageSize.height}`);
        outline.setAttribute("points", quad?.map((p) => `${p.x},${p.y}`).join(" ") ?? "");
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
      outline.setAttribute("points", "");
      show("failed", "Live outline unavailable. The shutter still works.");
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
        if (enabled) throw new Error("This camera has no controllable flash.");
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
      const message = "The camera needs HTTPS or localhost. Import photos instead.";
      return fail(message, new Error(message));
    }
    state.set({ status: "starting", error: "" });
    startButton.disabled = true;
    $("camera-message").textContent = "Waiting for camera access…";
    try {
      const permission = await navigator.permissions?.query({ name: "camera" as PermissionName }).catch(() => null);
      if (own !== session) return;
      if (permission?.state === "denied") throw new DOMException("Camera access is blocked", "NotAllowedError");
      const opened = await (target ? openExact(target) : openPreferred(preferences));
      if (own !== session) return stopStream(opened);
      stream = opened;
      video.srcObject = opened;
      const track = opened.getVideoTracks()[0];
      track.addEventListener("ended", () => { if (own === session) release(); });
      await video.play();
      if (own !== session) return;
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
      return fail(CAMERA_ERRORS[name] ?? `Camera failed to start: ${errorText(error)}`, error);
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

  const capture = async (picked?: Picked) => {
    await painted();
    if (!stream || !video.videoWidth) return;
    const canvas = document.createElement("canvas");
    const { x, y, width, height } = zoom.crop();
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d")?.drawImage(video, x, y, width, height, 0, 0, width, height);
    const quads = picked?.quads.map((quad) => quad.map((point) => ({
      x: Math.max(0, Math.min(width, point.x * video.videoWidth / picked.frame.width - x)),
      y: Math.max(0, Math.min(height, point.y * video.videoHeight / picked.frame.height - y))
    })) as Quad);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.95));
    if (!blob) return notify("Couldn't capture that frame. Try again.");
    keepUnsaved(await addPhotos([blob], picked?.format ?? format, quads));
  };

  const snap = (picked?: Picked) => {
    const viewfinder = $("viewfinder");
    viewfinder.classList.add("captured");
    setTimeout(() => viewfinder.classList.remove("captured"), 120);
    capture(picked).catch((error) => notify(`Couldn't capture that frame: ${errorText(error)}`));
  };
  const picker = createLivePicker(snap);

  shutter.addEventListener("click", () => snap());
  startButton.addEventListener("click", () => start());
  stopButton.addEventListener("click", () => {
    wanted = false;
    release();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) release();
    else if (wanted && !$("camera-view").hidden) start();
  });
  window.addEventListener("pagehide", release);
  showOff(OFF_MESSAGE);

  return {
    format: () => format,
    pause: release,
    resume: () => { if (wanted) start(); },
    setLive,
    setTorch,
    switchCamera,
    getState: state.get,
    subscribe: state.subscribe
  };
}
