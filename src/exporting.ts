import { CANCELLED } from "./engine/background";
import { engine } from "./engine/client";
import { surfaceOf } from "./effects/surface";
import { PRINT_PROFILES } from "./imaging/profiles";
import { takenAt } from "./photoFile";
import { safeSave } from "./safeBase";
import { handOver } from "./handOver";
import { files } from "./fileCache";
import { ensureInk, mayUpscale, whenSpare } from "./queue";
import { roomLeft, store } from "./store";
import { analysisKey, censorNeedsReview, censorOf, Photo, photoState, signatureOf } from "./types";
import { errorText, notify } from "./ui/dom";

export type ExportKind = "jpeg" | "png" | "original";

const SHINE_KEY = "cheki-camera.shine";
const shineListeners = new Set<() => void>();

export const shine = {
  get: () => localStorage.getItem(SHINE_KEY) !== "off",
  set: (on: boolean) => {
    localStorage.setItem(SHINE_KEY, on ? "on" : "off");
    shineListeners.forEach((listener) => listener());
  },
  subscribe: (listener: () => void) => { shineListeners.add(listener); }
};

/** When the picture was taken plus the photo's own number: files sort like a camera roll, and saving again gives the same name. Prints of one second differ by the end. */
async function baseName(photo: Photo) {
  const { date } = await takenAt(photo.original, photo.createdAt / 1000);
  const [day, time] = date.split(" ");
  return `cheki-${day.replaceAll(":", "-")}-${time.replaceAll(":", "")}-${String(photo.createdAt % 1000).padStart(3, "0")}${photo.id.slice(0, 4)}`;
}

const extension = (type: string) => ({ "image/png": "png", "image/webp": "webp", "image/heic": "heic", "image/heif": "heif", "image/gif": "gif", "image/avif": "avif" })[type] ?? "jpg";

/** Long side in inches of the film a print is, so the file knows its real size. */
function filmInches({ settings, analyses, size }: Photo) {
  if (settings.format !== "cheki" || settings.photoOnly || !size) return null;
  const long = Math.max(size.width, size.height), short = Math.min(size.width, size.height);
  const landscape = size.width > size.height !== !!(settings.turns % 2);
  /** Other corners than the detected ones may hold another film. Square and wide have nearly the same shape, but only wide is landscape. */
  const shaped = long / short > 1.4 ? "mini" : landscape ? "wide" : "square";
  const kind = settings.quad ? shaped : analyses[analysisKey(settings)]?.kind;
  const film = PRINT_PROFILES.find((profile) => profile.kind === kind);
  return film ? Math.max(film.width, film.height) / 25.4 : null;
}

export type SavedPrint = { blob: Blob; name: string; reduced?: boolean };

/** The saved file: rendered again from the original at full size. The PNG has no lossy step on the way. */
async function build(photo: Photo, kind: ExportKind, { preview = false, background = false, shiny = shine.get() } = {}): Promise<SavedPrint> {
  const name = await baseName(photo);
  if (kind === "original") return { blob: photo.original, name: `${name}-original.${extension(photo.original.type)}` };
  if (photoState(photo) !== "ready") throw new Error("Wait for this photo to finish processing.");
  const safe = await safeSave(photo);
  if (!safe || !photo.size) throw new Error("Crop this photo first.");
  const taken = preview ? null : await takenAt(photo.original, photo.createdAt / 1000);
  const surface = shiny ? surfaceOf(photo) : null, inches = filmInches(photo);
  if (background && !mayUpscale()) throw new Error(CANCELLED);
  const saved = await engine.save({ ...safe, preview, background, type: `image/${kind}`, surface, signature: shiny ? safe.signature : null, taken, inches });
  return { ...saved, name: `${name}.${kind === "png" ? "png" : "jpg"}` };
}

const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes, 0, 12), (byte) => byte.toString(16).padStart(2, "0")).join("");
const contents = new WeakMap<Blob, Promise<string>>();
const looks = new WeakMap<Photo, Map<boolean, Promise<string>>>();

function contentOf(blob: Blob) {
  const known = contents.get(blob) ?? blob.arrayBuffer().then((bytes) => crypto.subtle.digest("SHA-256", bytes)).then(hex);
  contents.set(blob, known);
  return known;
}

/** Names what the person made of this photo: crop, settings, shine, ink and the pixels of the censor. Any edit gives another key. */
export function looksKey(photo: Photo, shiny = shine.get()) {
  const known = looks.get(photo) ?? new Map<boolean, Promise<string>>();
  looks.set(photo, known);
  const key = known.get(shiny) ?? (async () => {
    const censor = censorOf(photo), signature = shiny && signatureOf(photo);
    const parts = [photo.settings, shiny, signature && await contentOf(signature), censor && [await contentOf(censor.mask), censor.style, censor.strength, censor.emoji, censor.marks]];
    return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parts))));
  })();
  known.set(shiny, key);
  return key;
}

/** Names one file of it. The app can still improve that by itself, by upscaling or by averaging the extra frames. */
const fileKey = async (photo: Photo, shiny: boolean) => [await looksKey(photo, shiny), photo.renderedKey, photo.size?.width, photo.negative ? "merged" : photo.burst?.length ?? 0].join("|");

/** The lossless file, taken from the ones prepared while the app was idle when it still fits. */
export async function printFile(photo: Photo): Promise<SavedPrint & { looks: string }> {
  const shiny = shine.get(), looks = await looksKey(photo, shiny), blob = await files.get(photo.id, await fileKey(photo, shiny));
  return { ...blob ? { blob, name: `${await baseName(photo)}.png` } : await build(photo, "png", { shiny }), looks };
}

export const isSaved = async (photo: Photo) => !!photo.saved && photo.saved === await looksKey(photo);

/** Remembers that this very version was saved. Its file stays until the next visit, in case the browser swallowed the download. */
export const markSaved = (id: string, looks: string) => store.keep(id, { saved: looks });

/** Prepared files may fill this much of what the browser allows, well below what extra frames may use. */
const FILES_SHARE = 0.3;
const unmade = new Set<string>();

/** Makes the lossless file of one finished print that has none yet, so that saving only has to hand it over. True when there may be more to do. */
async function prepareOne() {
  if (!await roomLeft(FILES_SHARE)) return false;
  for (const photo of store.all()) {
    if (unmade.has(photo.id) || photoState(photo) !== "ready" || censorNeedsReview(photo)) continue;
    try {
      const shiny = shine.get(), key = await fileKey(photo, shiny);
      if (files.keyOf(photo.id) === key || await isSaved(photo)) continue;
      const { blob, reduced } = await build(photo, "png", { background: true, shiny });
      if (reduced) unmade.add(photo.id);
      else if (store.get(photo.id)) await files.put({ id: photo.id, key, blob });
    } catch (error) {
      if (error instanceof Error && error.message === CANCELLED) return false;
      unmade.add(photo.id);
      console.warn("Could not prepare a file", error);
    }
    return true;
  }
  return false;
}

whenSpare(prepareOne);

/** The photo as it is now, with its signature looked for if that is still due. */
async function current(id: string) {
  await ensureInk(id);
  return store.get(id);
}

type Prepared = { parts: unknown[]; file: ReturnType<typeof printFile> };
let prepared: Prepared | null = null;
let sheet = 0;

/** The lossless file is started as soon as the save sheet opens, so that it is usually ready when Save is tapped. */
function losslessOf(photo: Photo) {
  const parts = [photo.output, signatureOf(photo), censorOf(photo), shine.get()];
  if (!prepared || parts.some((part, i) => part !== prepared!.parts[i])) {
    const own: Prepared = prepared = { parts, file: printFile(photo) };
    own.file.catch(() => { if (prepared === own) prepared = null; });
  }
  return prepared.file;
}

export async function exportPreview(photo: Photo) {
  const own = sheet;
  const { blob } = await build(photo, "jpeg", { preview: true });
  current(photo.id).then((latest) => latest && own === sheet ? losslessOf(latest) : undefined).catch((error) => console.warn("Could not prepare the file", error));
  return blob;
}

export function endPreview() {
  sheet++;
  prepared = null;
  void engine.releaseSave();
}

const SLOW_MS = 400;
const REDUCED = "Saved at screen size only. This photo is too large for this device.";

export async function exportPhoto(photo: Photo, kind: ExportKind) {
  const slow = setTimeout(() => notify("Saving…"), SLOW_MS);
  try {
    const latest = kind === "original" ? photo : await current(photo.id) ?? photo;
    const made: SavedPrint & { looks?: string } = await (kind === "png" ? losslessOf(latest) : build(latest, kind));
    clearTimeout(slow);
    const handed = await handOver([made]);
    if (handed === "closed") return;
    if (handed === "tap") return notify("The file is ready. Tap Save again.");
    if (made.looks) await markSaved(latest.id, made.looks).catch((error) => console.warn("Could not mark the photo as saved", error));
    notify(made.reduced ? REDUCED : "Saved.");
  } catch (error) {
    clearTimeout(slow);
    notify(`Export failed: ${errorText(error)}`);
  }
}
