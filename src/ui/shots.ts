import { videoToStill } from "../camera/mapping";
import type { StillCamera } from "../camera/stills";
import type { Quad } from "../imaging/geometry";
import { addPhotos, queue } from "../queue";
import type { Format, Size } from "../types";
import { errorText, notify } from "./dom";
import { keepUnsaved } from "./unsaved";

type Rect = Size & { x: number; y: number };
export type Shot = { still: StillCamera | null; video: HTMLVideoElement; view: Rect; quads?: Quad[]; format?: Format; flash: boolean };

const BACKUP_SIDE = 2048;
const PREVIEW_SIDE = 240;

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

function grab(video: HTMLVideoElement, limit: number) {
  const scale = Math.min(1, limit / Math.max(video.videoWidth, video.videoHeight));
  return createImageBitmap(video, { resizeWidth: Math.round(video.videoWidth * scale), resizeHeight: Math.round(video.videoHeight * scale), resizeQuality: "high" });
}

async function encode(source: ImageBitmap, { x, y, width, height }: Rect) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")?.drawImage(source, x, y, width, height, 0, 0, width, height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.95));
  canvas.width = canvas.height = 0;
  if (!blob) throw new Error("The picture couldn't be encoded.");
  return blob;
}

async function save({ still, view, quads, format, flash }: Shot, preview: Size, frame: Promise<ImageBitmap>, onSize: (size: Size) => void) {
  const started = performance.now();
  const processing = queue.busy();
  const photo = still && await still.take(flash).catch((error) => {
    console.warn("takePhoto failed, saving the video frame", error);
    return null;
  });
  const took = performance.now() - started;
  const backup = await frame;
  const source = photo ? await sizeOf(photo) : { width: backup.width, height: backup.height };
  const map = videoToStill(preview, source);
  const from = map(view);
  const to = map({ x: view.x + view.width, y: view.y + view.height });
  const x = Math.round(clamp(from.x, source.width));
  const y = Math.round(clamp(from.y, source.height));
  const area = { x, y, width: Math.round(clamp(to.x, source.width)) - x, height: Math.round(clamp(to.y, source.height)) - y };
  const whole = area.width === source.width && area.height === source.height;
  let blob = photo;
  if (!blob || !whole) {
    const bitmap = blob ? await createImageBitmap(blob) : backup;
    blob = await encode(bitmap, area);
    bitmap.close();
  }
  const mapped = quads?.map((quad) => quad.map((point) => {
    const moved = map(point);
    return { x: clamp(moved.x - x, area.width), y: clamp(moved.y - y, area.height) };
  }) as Quad);
  console.info(`[shot] ${photo ? "takePhoto" : "video frame"} ${area.width}×${area.height}, sensor image ${source.width}×${source.height}, preview ${preview.width}×${preview.height}, capture ${Math.round(took)} ms${processing ? " while processing" : ""}, total ${Math.round(performance.now() - started)} ms${mapped ? `, quads ${JSON.stringify(mapped.map((quad) => quad.map((point) => [Math.round(point.x), Math.round(point.y)])))}` : ""}`);
  if (photo) onSize(source);
  else if (still) notify(`Full photo failed. Saved the preview frame instead: ${area.width}×${area.height}.`);
  backup.close();
  keepUnsaved(await addPhotos([blob], format, mapped));
}

export function createShots(onSize: (size: Size) => void) {
  let last: Promise<unknown> = Promise.resolve();
  return {
    take: (shot: Shot) => {
      const preview = { width: shot.video.videoWidth, height: shot.video.videoHeight };
      const frame = grab(shot.video, shot.still ? BACKUP_SIDE : Infinity);
      setCapturing({ ...capturing, count: capturing.count + 1 });
      frame.then((bitmap) => { if (capturing.count) setCapturing({ ...capturing, preview: previewOf(bitmap, preview, shot.view) }); }).catch(() => {});
      last = last.then(() => save(shot, preview, frame, onSize)).catch((error) => notify(`Couldn't capture that frame: ${errorText(error)}`)).finally(() => {
        const count = capturing.count - 1;
        setCapturing({ count, preview: count ? capturing.preview : null });
      });
    },
    drained: () => last
  };
}
