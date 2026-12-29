import { engine } from "./engine/client";
import { colorSpaceOf } from "./photoFile";
import { store } from "./store";
import { CENSOR_REVIEW, censorNeedsReview, censorOf, Photo, SaveInput, signatureOf } from "./types";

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
const cache = new Map<Blob, Entry>();

const editOf = ({ mask, style, strength, emoji, marks }: Edit) => ({ mask, style, strength, emoji, marks });
const sameEdit = (a: Edit | null, b: Edit | null) => a?.mask === b?.mask && a?.style === b?.style && a?.strength === b?.strength && a?.emoji === b?.emoji && a?.marks === b?.marks;

/** Without a censor and without ink the crop is shown as it is, so nothing has to be drawn. */
const compose = async (source: Blob, edit: Edit | null, ink: Blob | null) => (edit || ink ? await engine.base(source, edit && editOf(edit), ink) : { image: source, signature: null, shield: null }) as unknown as SafeBase;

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
  return { key: `${id}|${renderedKey}|${size?.width}x${size?.height}|${negative ? "merged" : burst.length}`, full, output, edit: edit && editOf(edit), signature: base.signature };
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
    const { image: blob } = await engine.base(photo.thumb, editOf(edit), null);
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
