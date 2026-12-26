import { censorCanvas, renderCensoredImage } from "./censor/render";
import { canvasBlob, createCanvas } from "./effects/canvas";
import { colorSpaceOf } from "./photoFile";
import { engine } from "./engine/client";
import { store } from "./store";
import { CENSOR_REVIEW, censorNeedsReview, censorOf, Photo, signatureOf } from "./types";
import { urlFor } from "./ui/dom";

declare const SAFE: unique symbol;

/**
 * The only pixels allowed on screen or in an export. `image` has the censor applied, `signature` is the
 * ink mask minus every censored area, and `shield` marks the censored areas no effect may be drawn over.
 */
export type SafeBase = Readonly<{ image: Blob; signature: Blob | null; shield: Blob | null; [SAFE]: true }>;

type Source = "output" | "plain";
type Edit = NonNullable<ReturnType<typeof censorOf>>;
type Entry = { edit: Edit | null; ink: Blob | null; promise: Promise<SafeBase>; result?: SafeBase };

const CACHE_LIMIT = 4;
const SHIELD_MARGIN = 0.003;
const cache = new Map<Blob, Entry>();

const sameEdit = (a: Edit | null, b: Edit | null) => a?.mask === b?.mask && a?.style === b?.style && a?.strength === b?.strength && a?.emoji === b?.emoji && a?.marks === b?.marks;

/** The censored area, grown by a hair so that resampling cannot let an effect touch it. */
async function shieldCanvas(mask: Blob, width: number, height: number) {
  const bitmap = await createImageBitmap(mask);
  const { canvas, context } = createCanvas(width, height);
  const reach = Math.max(2, Math.round(Math.max(width, height) * SHIELD_MARGIN));
  for (const dx of [-reach, 0, reach]) for (const dy of [-reach, 0, reach]) context.drawImage(bitmap, dx, dy, width, height);
  bitmap.close();
  const pixels = context.getImageData(0, 0, width, height);
  for (let i = 0; i < pixels.data.length; i += 4) {
    pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = 255;
    pixels.data[i + 3] = pixels.data[i + 3] ? 255 : 0;
  }
  context.putImageData(pixels, 0, 0);
  return canvas;
}

/** White where there is signature ink and nothing is censored; the saved layer's own colours are dropped. */
async function inkMask(ink: Blob, shield: HTMLCanvasElement | null, width: number, height: number) {
  const bitmap = await createImageBitmap(ink);
  const { canvas, context } = createCanvas(width, height);
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  context.globalCompositeOperation = "source-in";
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  if (shield) {
    context.globalCompositeOperation = "destination-out";
    context.drawImage(shield, 0, 0);
  }
  return canvasBlob(canvas);
}

async function compose(source: Blob, edit: Edit | null, ink: Blob | null) {
  const image = edit ? await renderCensoredImage(urlFor(source), edit) : source;
  if (!edit && !ink) return { image, signature: null, shield: null } as unknown as SafeBase;
  const bitmap = await createImageBitmap(image);
  const { width, height } = bitmap;
  bitmap.close();
  const shield = edit ? await shieldCanvas(edit.mask, width, height) : null;
  return { image, signature: ink ? await inkMask(ink, shield, width, height) : null, shield: shield ? await canvasBlob(shield) : null } as unknown as SafeBase;
}

export function safeBase(photo: Photo, from: Source = "output"): Promise<SafeBase | null> {
  if (censorNeedsReview(photo)) return Promise.reject(new Error(CENSOR_REVIEW));
  const source = photo[from];
  if (!source) return Promise.resolve(null);
  const edit = censorOf(photo);
  const ink = from === "output" ? signatureOf(photo) : null;
  const previous = cache.get(source);
  cache.delete(source);
  if (previous && sameEdit(previous.edit, edit) && previous.ink === ink) {
    cache.set(source, previous);
    return previous.promise;
  }
  const entry: Entry = { edit, ink, promise: compose(source, edit, ink) };
  entry.promise.then((result) => { entry.result = result; }, () => {
    if (cache.get(source) === entry) cache.delete(source);
  });
  cache.set(source, entry);
  for (const key of cache.keys()) if (cache.size > CACHE_LIMIT) cache.delete(key);
  return entry.promise;
}

export const safeImage = (photo: Photo, from: Source = "output") => safeBase(photo, from).then((base) => base?.image ?? null, () => null);

/** The same as a `SafeBase`, with the picture as pixels at the camera's own resolution, for the saved file. */
export type SafeFull = Omit<SafeBase, "image"> & { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D };

type Held = { output: Blob; picture: Promise<ImageBitmap | null> };
let held: Held | null = null;

/** The last full-size render is kept while its save sheet is open, so turning shine or the censor on doesn't repeat it. */
export function releaseFull() {
  held?.picture.then((picture) => setTimeout(() => picture?.close()));
  held = null;
}

function heldPicture(photo: Photo, output: Blob, colorSpace: PredefinedColorSpace) {
  if (held?.output !== output) {
    releaseFull();
    held = { output, picture: fullPicture(photo, colorSpace) };
  }
  return held.picture;
}

async function fullPicture({ original, geometry, size, gain = null, renderedKey }: Photo, colorSpace: PredefinedColorSpace) {
  if (!geometry || !size) return null;
  const { enhance, beauty } = JSON.parse(renderedKey);
  return engine.fullSize({ original, geometry, size, gain, enhance, beauty, colorSpace }).catch((error) => {
    console.warn("Could not render the full size, saving the stored crop", error);
    return null;
  });
}

export async function safeFull(photo: Photo): Promise<SafeFull | null> {
  const base = await safeBase(photo);
  if (!base || !photo.output) return null;
  const wide = await colorSpaceOf(photo.original).catch(() => "srgb" as const);
  const full = await heldPicture(photo, photo.output, wide);
  const picture = full ?? await createImageBitmap(photo.output);
  const target = createCanvas(picture.width, picture.height, full ? wide : "srgb");
  target.context.drawImage(picture, 0, 0);
  if (!full) picture.close();
  const edit = censorOf(photo);
  if (edit) await censorCanvas(target, edit);
  const { signature, shield } = base;
  return { ...target, signature, shield } as SafeFull;
}

/** An unprocessed original can't be censored, so it stays hidden once a photo has or needs a censor. */
export const mayShowOriginal = (photo: Photo) => !photo.censor && !photo.censorReview;

const thumbs = new WeakMap<Blob, Promise<Blob>>();
let rendering: Promise<unknown> = Promise.resolve();

export function censoredThumb(photo: Photo): Promise<Blob> {
  if (censorNeedsReview(photo)) return Promise.reject(new Error(CENSOR_REVIEW));
  const edit = censorOf(photo);
  if (!edit) return Promise.resolve(photo.thumb);
  if (edit.thumb?.key === photo.renderedKey) return Promise.resolve(edit.thumb.blob);
  const pending = thumbs.get(edit.mask);
  if (pending) return pending;
  const result = rendering.then(async () => {
    const blob = await renderCensoredImage(urlFor(photo.thumb), edit);
    await store.update(photo.id, ({ censor, renderedKey }) => censor?.mask === edit.mask && renderedKey === photo.renderedKey ? { censor: { ...censor, thumb: { key: renderedKey, blob } } } : {});
    return blob;
  });
  rendering = result.catch(() => undefined);
  thumbs.set(edit.mask, result);
  result.finally(() => thumbs.delete(edit.mask)).catch(() => undefined);
  return result;
}

export function safeBlobs(photos: Photo[]) {
  const live = new Set(photos.flatMap((photo) => [photo.output, photo.plain]));
  for (const source of cache.keys()) if (!live.has(source)) cache.delete(source);
  return [
    ...Array.from(cache.values()).flatMap(({ result }) => result ? [result.image, result.signature, result.shield] : []),
    ...photos.map((photo) => photo.censor?.thumb?.blob)
  ].filter((blob): blob is Blob => !!blob);
}
