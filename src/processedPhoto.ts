import { renderCensoredImage } from "./censor/render";
import { CENSOR_REVIEW, censorNeedsReview, censorOf, Photo, signatureOf } from "./types";
import { store } from "./store";
import { urlFor } from "./ui/dom";

type Entry = { edit: NonNullable<ReturnType<typeof censorOf>>; promise: Promise<Blob>; result?: Blob };
const CACHE_LIMIT = 3;
const cache = new Map<Blob, Entry>();

const sameEdit = (a: Entry["edit"], b: Entry["edit"]) => a.mask === b.mask && a.style === b.style && a.strength === b.strength;

export function processedPhoto(photo: Photo): Promise<Blob | null> {
  if (censorNeedsReview(photo)) return Promise.reject(new Error(CENSOR_REVIEW));
  const source = photo.output;
  const edit = censorOf(photo);
  if (!source || !edit) return Promise.resolve(source);
  const previous = cache.get(source);
  cache.delete(source);
  if (previous && sameEdit(previous.edit, edit)) {
    cache.set(source, previous);
    return previous.promise;
  }
  const entry: Entry = { edit, promise: Promise.resolve(source) };
  entry.promise = renderCensoredImage(urlFor(source), edit).then((result) => {
    entry.result = result;
    return result;
  }).catch((error) => {
    if (cache.get(source) === entry) cache.delete(source);
    throw error;
  });
  cache.set(source, entry);
  for (const key of cache.keys()) if (cache.size > CACHE_LIMIT) cache.delete(key);
  return entry.promise;
}

const thumbs = new WeakMap<Blob, Promise<Blob>>();
let rendering: Promise<unknown> = Promise.resolve();

export function censoredThumb(photo: Photo): Promise<Blob> {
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

export function processedBlobs(photos: Photo[]) {
  const live = new Set(photos.map((photo) => photo.output));
  for (const source of cache.keys()) if (!live.has(source)) cache.delete(source);
  return [
    ...Array.from(cache.values()).flatMap((entry) => entry.result ? [entry.result] : []),
    ...photos.flatMap((photo) => photo.censor?.thumb ? [photo.censor.thumb.blob] : [])
  ];
}

const masks = new WeakMap<Blob, Promise<Blob>>();

export function signatureMask(photo: Photo) {
  const blob = signatureOf(photo);
  if (!blob) return Promise.resolve(null);
  let result = masks.get(blob);
  if (!result) {
    result = (async () => {
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d")!;
      context.drawImage(bitmap, 0, 0);
      bitmap.close();
      context.globalCompositeOperation = "source-in";
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      return new Promise<Blob>((resolve, reject) => canvas.toBlob((mask) => mask ? resolve(mask) : reject(new Error("Couldn't encode signature mask"))));
    })();
    masks.set(blob, result);
  }
  return result;
}
