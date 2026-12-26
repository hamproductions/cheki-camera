import { renderCensoredImage } from "./censor/render";
import { canvasBlob, createCanvas } from "./effects/canvas";
import { colorSpaceOf } from "./photoFile";
import { store } from "./store";
import { CENSOR_REVIEW, censorNeedsReview, censorOf, Photo, SaveInput, signatureOf } from "./types";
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

/**
 * Everything the worker needs to write a file from the original: the only way pixels at full size leave the app.
 * The censor always travels with them and is drawn there before anything else.
 */
export async function safeSave(photo: Photo): Promise<Pick<SaveInput, "key" | "full" | "output" | "edit" | "signature"> | null> {
  const base = await safeBase(photo);
  if (!base || !photo.output) return null;
  const { id, original, burst = [], negative = null, output, geometry, size, gain = null, renderedKey } = photo;
  const { enhance, beauty } = JSON.parse(renderedKey);
  const colorSpace = await colorSpaceOf(original).catch(() => "srgb" as const);
  const full = geometry && size ? { original, burst, negative, geometry, size, gain, enhance, beauty, colorSpace } : null;
  const edit = censorOf(photo);
  return { key: `${id}|${renderedKey}|${size?.width}x${size?.height}|${negative ? "merged" : burst.length}`, full, output, edit: edit && { mask: edit.mask, style: edit.style, strength: edit.strength, emoji: edit.emoji, marks: edit.marks }, signature: base.signature };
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
