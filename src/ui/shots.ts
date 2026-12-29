import { videoToStill } from "../camera/mapping";
import type { StillCamera } from "../camera/stills";
import type { Quad } from "../imaging/geometry";
import { addPhotos } from "../adding";
import { cameraUse } from "../cameraUse";
import { queue } from "../queue";
import { files } from "../fileCache";
import { roomLeft, store } from "../store";
import { engine } from "../engine/client";
import { type Area as Rect, type BurstFrame, type Format, photoState, type Size } from "../types";
import { blobDataUrl } from "../effects/canvas";
import { errorText, notify } from "./dom";
import { keepUnsaved } from "./unsaved";

/** `target` is where the outline last saw the print, in video pixels. */
export type Shot = { still: StillCamera | null; video: HTMLVideoElement; view: Rect; target?: Quad | null; live: boolean; quads?: Quad[]; format?: Format; flash: boolean };

const BACKUP_SIDE = 2048;
/** A shot that waited longer than this for the one before is made from the frame of the tap, since the camera sees something else by now. */
const LATE_MS = 100;
const PREVIEW_SIDE = 240;
/** Frames taken along with the photo. They are averaged into it when it is saved, which removes noise. */
const EXTRA_FRAMES = 2;
const EXTRA_WAIT_MS = 700;
/** Frames much smaller than the photo would blur it. */
const EXTRA_SIZE = 0.7;
const TARGET_MARGIN = 0.12;

const LIVE_SIDE = 480;
/** An outline may reach this much past the part of the picture that is kept, as a share of it. */
const EDGE = 0.03;

/** Cuts the print out of the frame of the moment, along the outline on screen or one found now. */
async function quickCrop(frame: ImageBitmap, preview: Size, { target, live, quads, format, view }: Shot) {
  if (quads || format === "free" || !target && !live) return null;
  const scale = frame.width / preview.width;
  let quad = target?.map((p) => ({ x: p.x * scale, y: p.y * scale })) as Quad | undefined;
  if (!quad) {
    const small = LIVE_SIDE / Math.max(frame.width, frame.height);
    const found = await engine.live(await createImageBitmap(frame, { resizeWidth: Math.round(frame.width * small), resizeHeight: Math.round(frame.height * small) }), format);
    quad = found.quad?.map((p) => ({ x: p.x / small, y: p.y / small })) as Quad | undefined;
  }
  const inView = quad?.every(({ x, y }) => x >= (view.x - EDGE * view.width) * scale && y >= (view.y - EDGE * view.height) * scale && x <= (view.x + view.width * (1 + EDGE)) * scale && y <= (view.y + view.height * (1 + EDGE)) * scale);
  return quad && inView ? engine.quick(await createImageBitmap(frame), quad) : null;
}

type Capturing = { count: number; preview: string | null };
let capturing: Capturing = { count: 0, preview: null };
const watchers = new Set<() => void>();
const setCapturing = (next: Capturing) => {
  capturing = next;
  watchers.forEach((watcher) => watcher());
};

export const captures = {
  get: () => capturing,
  subscribe: (watcher: () => void) => { watchers.add(watcher); }
};

function previewOf(frame: ImageBitmap, video: Size, { x, y, width, height }: Rect) {
  const scale = frame.width / video.width;
  const fit = Math.min(1, PREVIEW_SIDE / Math.max(width, height) / scale);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale * fit));
  canvas.height = Math.max(1, Math.round(height * scale * fit));
  canvas.getContext("2d")?.drawImage(frame, x * scale, y * scale, width * scale, height * scale, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.7);
}

const clamp = (value: number, max: number) => Math.max(0, Math.min(max, value));

async function sizeOf(blob: Blob): Promise<Size> {
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = () => reject(new Error("The photo couldn't be read.")); });
    return { width: image.naturalWidth, height: image.naturalHeight };
  } finally {
    URL.revokeObjectURL(url);
  }
}

const PAINT_MS = 100;
/** Ends once the browser has shown what was changed before. A hidden page shows nothing, so it doesn't wait for ever. */
const painted = () => new Promise<void>((resolve) => {
  requestAnimationFrame(() => setTimeout(resolve));
  setTimeout(resolve, PAINT_MS);
});

function grab(video: HTMLVideoElement, limit: number) {
  const scale = Math.min(1, limit / Math.max(video.videoWidth, video.videoHeight));
  return createImageBitmap(video, { resizeWidth: Math.round(video.videoWidth * scale), resizeHeight: Math.round(video.videoHeight * scale), resizeQuality: "high" });
}

type Extra = { bitmap: ImageBitmap; area: Rect };

function around(video: HTMLVideoElement, view: Rect, target?: Quad | null): Rect {
  if (!target) return view;
  const xs = target.map((point) => point.x), ys = target.map((point) => point.y);
  const margin = TARGET_MARGIN * Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const x = Math.round(clamp(Math.min(...xs) - margin, video.videoWidth)), y = Math.round(clamp(Math.min(...ys) - margin, video.videoHeight));
  return { x, y, width: Math.round(clamp(Math.max(...xs) + margin, video.videoWidth)) - x, height: Math.round(clamp(Math.max(...ys) + margin, video.videoHeight)) - y };
}

/** The next preview frames, cut to the print. It gives up quickly, so it never holds back the next shot. */
async function extras(video: HTMLVideoElement, area: Rect) {
  const found: Extra[] = [];
  const deadline = performance.now() + EXTRA_WAIT_MS;
  if (!("requestVideoFrameCallback" in video) || !area.width || !area.height) return found;
  while (found.length < EXTRA_FRAMES) {
    const left = deadline - performance.now();
    const fresh = left > 0 && await Promise.race([new Promise<true>((resolve) => video.requestVideoFrameCallback(() => resolve(true))), new Promise<false>((resolve) => setTimeout(() => resolve(false), left))]);
    if (!fresh) break;
    const bitmap = await createImageBitmap(video, area.x, area.y, area.width, area.height).catch(() => null);
    if (!bitmap) break;
    found.push({ bitmap, area });
  }
  return found;
}

/** Frames of this many shots may wait in memory for the finished print, which comes first. */
const HELD_SHOTS = 2;
const HELD_CHECK_MS = 500;
let heldShots = 0;
/** Shots for which the camera is still busy. */
let taking = 0;
/** The frame of the last tap, until it was taken from the video. */
let grabbing: Promise<unknown> | null = null;

async function printsFirst() {
  heldShots++;
  try {
    while (queue.waiting() && heldShots <= HELD_SHOTS) await new Promise((resolve) => setTimeout(resolve, HELD_CHECK_MS));
  } finally {
    heldShots--;
  }
}

async function keepExtras(ids: string[], found: Extra[], map: (point: { x: number; y: number }) => { x: number; y: number }, kept: Rect) {
  await printsFirst();
  const burst: BurstFrame[] = [];
  for (const { bitmap, area } of found) {
    const from = map(area), to = map({ x: area.x + area.width, y: area.y + area.height });
    burst.push({ blob: await engine.png(bitmap), area: [(from.x - kept.x) / kept.width, (from.y - kept.y) / kept.height, (to.x - from.x) / kept.width, (to.y - from.y) / kept.height] });
  }
  for (const id of ids) await store.keep(id, { burst });
}

type Taken = { photo: Blob | null; took: number; late: boolean };

/** The only part of a shot that needs the camera. A failed one is made from the frame of the tap. */
async function capture({ still, flash }: Shot, late: boolean): Promise<Taken> {
  const started = performance.now();
  const photo = still && !late && await still.take(flash).catch((error) => {
    console.warn("takePhoto failed, saving the video frame", error);
    return null;
  }) || null;
  return { photo, took: performance.now() - started, late };
}

type Frames = { frame: Promise<ImageBitmap>; first: Promise<Blob>; quick: Promise<Blob | null>; more: Promise<Extra[]> };

/** Cuts the shot to what the viewfinder showed and stores it, behind the next one. `onKept` hears when it is among the photos. */
async function develop({ still, view, quads, format }: Shot, preview: Size, { photo, took, late }: Taken, { frame, first, quick, more }: Frames, onSize: (size: Size) => void, onKept: () => void) {
  const started = performance.now();
  const backup = await frame.catch((error) => {
    if (!photo) throw error;
    return null;
  });
  const source = photo ? await sizeOf(photo) : { width: backup!.width, height: backup!.height };
  const map = videoToStill(preview, source);
  const from = map(view);
  const to = map({ x: view.x + view.width, y: view.y + view.height });
  const x = Math.round(clamp(from.x, source.width));
  const y = Math.round(clamp(from.y, source.height));
  const area = { x, y, width: Math.round(clamp(to.x, source.width)) - x, height: Math.round(clamp(to.y, source.height)) - y };
  const whole = area.width === source.width && area.height === source.height;
  const cut = () => engine.cut(photo ?? backup!, area);
  /** Rather the whole photo than none. */
  const blob = photo && whole ? photo : await cut().catch(cut).catch((error) => {
    if (!photo) throw error;
    console.warn("Could not cut the shot to the viewfinder", error);
    return photo;
  });
  const kept = blob === photo ? { x: 0, y: 0, ...source } : area;
  const mapped = quads?.map((quad) => quad.map((point) => {
    const moved = map(point);
    return { x: clamp(moved.x - kept.x, kept.width), y: clamp(moved.y - kept.y, kept.height) };
  }) as Quad);
  console.info(`[shot] ${photo ? "takePhoto" : "video frame"} ${area.width}×${area.height}, sensor image ${source.width}×${source.height}, preview ${preview.width}×${preview.height}, capture ${Math.round(took)} ms, developed in ${Math.round(performance.now() - started)} ms${mapped ? `, quads ${JSON.stringify(mapped.map((quad) => quad.map((point) => [Math.round(point.x), Math.round(point.y)])))}` : ""}`);
  if (photo) onSize(source);
  else if (late) notify(`The camera was busy, so a smaller preview was saved instead: ${area.width}×${area.height}.`);
  else if (still) notify(`Couldn't take a full-size photo, so a smaller preview was saved instead: ${area.width}×${area.height}.`);
  let ids: string[] = [];
  const adding = addPhotos([blob], { format, quads: mapped, first: await first.catch(() => undefined), onIds: (added) => { ids = added; onKept(); } });
  void quick.then((crop) => crop && Promise.all(ids.map((id) => store.update(id, (current) => current.quick || current.settings.quad || photoState(current) !== "pending" ? {} : { quick: crop, thumb: crop })))).catch((error) => console.warn("Could not store the first look", error));
  void quick.finally(() => backup?.close());
  keepUnsaved(await adding);
  const found = await more;
  const useful = ids.length > 0 && found.length > 0 && Math.max(preview.width, preview.height) >= EXTRA_SIZE * Math.max(source.width, source.height) && (await roomLeft() || await files.clear() && await roomLeft());
  if (useful) void keepExtras(ids, found, map, kept).catch((error) => {
    found.forEach(({ bitmap }) => bitmap.close());
    console.warn("Could not keep the extra frames", error);
  });
  else found.forEach(({ bitmap }) => bitmap.close());
}

export function createShots(onSize: (size: Size) => void) {
  let camera: Promise<unknown> = Promise.resolve(), developed: Promise<unknown> = Promise.resolve();
  return {
    take: (shot: Shot) => {
      cameraUse.touch();
      const preview = { width: shot.video.videoWidth, height: shot.video.videoHeight };
      const tapped = performance.now(), waits = taking > 0;
      const taken = camera.then(() => capture(shot, !!shot.still && waits && performance.now() - tapped > LATE_MS));
      /** The camera's own photo is on its way, so the tap may show first. Without one this frame is the photo. */
      const frame = shot.still && !waits ? painted().then(() => grab(shot.video, BACKUP_SIDE)) : grab(shot.video, Infinity);
      const grabbed: Promise<unknown> = grabbing = frame.catch(() => undefined).finally(() => { if (grabbing === grabbed) grabbing = null; });
      const more = frame.then(() => extras(shot.video, around(shot.video, shot.view, shot.target)), () => []).catch(() => []);
      setCapturing({ ...capturing, count: capturing.count + 1 });
      const looked = frame.then((bitmap) => previewOf(bitmap, preview, shot.view));
      looked.then((url) => { if (capturing.count) setCapturing({ ...capturing, preview: url }); }).catch(() => {});
      const first = looked.then(async (url) => (await fetch(url)).blob());
      first.catch(() => {});
      const quick = frame.then((bitmap) => quickCrop(bitmap, preview, shot)).catch((error) => {
        console.warn("No first look at this shot", error);
        return null;
      });
      quick.then((crop) => crop && blobDataUrl(crop)).then((url) => { if (url && capturing.count) setCapturing({ ...capturing, preview: url }); });
      let kept = false;
      const onKept = () => {
        if (kept) return;
        kept = true;
        const count = capturing.count - 1;
        setCapturing({ count, preview: count ? capturing.preview : null });
      };
      taking++;
      camera = taken.finally(() => { taking--; }).catch(() => undefined);
      developed = Promise.all([taken, developed]).then(([picture]) => develop(shot, preview, picture, { frame, first, quick, more }, onSize, onKept)).catch((error) => {
        void more.then((found) => found.forEach(({ bitmap }) => bitmap.close()));
        notify(`Couldn't take that photo. Try again. (${errorText(error)})`);
      }).finally(onKept);
    },
    /** What still needs the picture on screen, if anything does. */
    grabbing: () => grabbing,
    /** Ends when the camera is no longer needed. */
    drained: () => camera
  };
}
