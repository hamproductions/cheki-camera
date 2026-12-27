import { CANCELLED } from "./engine/background";
import { engine } from "./engine/client";
import { surfaceOf } from "./effects/surface";
import { PRINT_PROFILES } from "./imaging/profiles";
import { takenAt } from "./photoFile";
import { safeSave } from "./safeBase";
import { handOver } from "./handOver";
import { files, FILTER } from "./fileCache";
import { cameraOpen, editing, ensureInk, keepSpare, mayContinue, whenSpare } from "./queue";
import { roomLeft, store } from "./store";
import { analysisKey, censorNeedsReview, censorOf, Look, Photo, photoState, signatureOf } from "./types";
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

export type SavedPrint = { blob: Blob; name: string; reduced?: boolean; rough?: boolean };

/** The stored crop still shows the first quick version, which the cleaner one replaces as soon as it was made. */
const roughLook = (photo: Photo) => !!photo.size && !!photo.geometry && photo.crisp !== photo.renderedKey && !!JSON.parse(photo.renderedKey).enhance;

/** Swaps the stored crop, and only that: whatever else changed meanwhile stays, and another crop is left alone. */
const refine = ({ id, renderedKey, geometry }: Photo, look?: Look | null) => store.keep(id, (current) => current.renderedKey === renderedKey && String(current.geometry) === String(geometry) ? { crisp: renderedKey, ...look } : {});

type BuildOptions = { preview?: boolean; background?: boolean; cancellable?: boolean; lookOnly?: boolean; shiny?: boolean; dropped?: () => boolean; onShare?: (share: number) => void };

/** The saved file: rendered again from the original at full size. The PNG has no lossy step on the way. */
async function build(photo: Photo, kind: ExportKind, { preview = false, background = false, cancellable = false, lookOnly = false, shiny = shine.get(), dropped, onShare }: BuildOptions = {}): Promise<SavedPrint> {
  const name = await baseName(photo);
  if (kind === "original") return { blob: photo.original, name: `${name}-original.${extension(photo.original.type)}` };
  if (photoState(photo) !== "ready") throw new Error("Wait for this photo to finish processing.");
  const safe = await safeSave(photo);
  if (!safe || !photo.size) throw new Error("Crop this photo first.");
  const taken = preview ? null : await takenAt(photo.original, photo.createdAt / 1000);
  const surface = shiny ? surfaceOf(photo) : null, inches = filmInches(photo);
  if (background && !mayContinue() || dropped?.()) throw new Error(CANCELLED);
  const due = !preview && roughLook(photo);
  const { look, ...saved } = await engine.save({ ...safe, look: due ? photo.size : null, preview, background, cancellable, lookOnly, type: `image/${kind}`, surface, signature: shiny ? safe.signature : null, taken, inches }, ({ fraction }) => onShare?.(fraction));
  if (due && !saved.rough && !saved.reduced && !editing()) await refine(photo, look).catch((error) => console.warn("Could not store the cleaner picture", error));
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
const fileKey = async (photo: Photo, shiny: boolean) => [await looksKey(photo, shiny), photo.renderedKey, photo.size?.width, photo.negative ? "merged" : photo.burst?.length ?? 0, FILTER].join("|");

/** Prepared files may fill this much of what the browser allows, well below what extra frames may use. */
const FILES_SHARE = 0.3;

/** The lossless file, taken from the ones prepared while the app was idle when it still fits. One made here is kept as well, since making it is slow. */
export async function printFile(photo: Photo, options: BuildOptions = {}): Promise<SavedPrint & { looks: string }> {
  const shiny = shine.get(), looks = await looksKey(photo, shiny), key = await fileKey(photo, shiny), blob = await files.get(photo.id, key);
  if (blob) return { blob, name: `${await baseName(photo)}.png`, looks };
  if (preparing?.id === photo.id) {
    if (preparing.key === key) {
      preparing.watch = options.onShare;
      options.onShare?.(preparing.share);
      const taken = await preparing.file.catch((error) => {
        if (error instanceof Error && error.message === CANCELLED) return null;
        throw error;
      });
      if (taken) return { ...taken, looks };
    } else keepSpare(false);
  }
  const made = await build(photo, "png", { ...options, shiny });
  if (!made.rough && !made.reduced && store.get(photo.id) && await roomLeft(FILES_SHARE)) await files.put({ id: photo.id, key, blob: made.blob }).catch((error) => console.warn("Could not keep the file", error));
  return { ...made, looks };
}

export const isSaved = async (photo: Photo) => !!photo.saved && photo.saved === await looksKey(photo);

/** Remembers that this very version was saved. Its file stays until the next visit, in case the browser swallowed the download. */
export const markSaved = (id: string, looks: string) => store.keep(id, { saved: looks });

/** The file being made while the app is idle. Opening the save sheet of the same photo takes it over instead of starting again. */
let preparing: { id: string; key: string; file: Promise<SavedPrint>; share: number; watch?: (share: number) => void } | null = null;

/** Versions that could not be made or stored. Trying again would repeat the work for nothing. */
const unmade = new Set<string>();
let viewed = "";

/** The photo on screen gets its cleaner picture before all others. */
export const prepareFirst = (id: string) => { viewed = id; };

/** Makes the lossless file of one finished print that has none yet, so that saving only has to hand it over, and the cleaner picture on screen with it. True when there may be more to do. */
async function prepareOne() {
  const room = await roomLeft(FILES_SHARE);
  for (const photo of [...store.all()].sort((a, b) => Number(b.id === viewed) - Number(a.id === viewed))) {
    if (photoState(photo) !== "ready" || censorNeedsReview(photo) || photo.burst && cameraOpen()) continue;
    const shiny = shine.get(), key = await fileKey(photo, shiny), version = `${photo.id}|${key}`;
    if (unmade.has(version)) continue;
    try {
      const wanted = room && files.keyOf(photo.id) !== key && !await isSaved(photo);
      if (!wanted && !roughLook(photo)) continue;
      const onShare = (share: number) => { if (preparing) { preparing.share = share; preparing.watch?.(share); } };
      const file = build(photo, "png", { background: true, lookOnly: !wanted, shiny, onShare });
      preparing = wanted ? { id: photo.id, key, file, share: 0 } : null;
      const { blob, reduced, rough } = await file;
      const now = store.get(photo.id);
      if (reduced || rough || now && now.renderedKey === photo.renderedKey && roughLook(now) && !editing()) unmade.add(version);
      if (!reduced && !rough && wanted && now) await files.put({ id: photo.id, key, blob });
    } catch (error) {
      if (error instanceof Error && error.message === CANCELLED) return false;
      unmade.add(version);
      console.warn("Could not prepare a file", error);
    } finally {
      preparing = null;
      keepSpare(false);
    }
    return true;
  }
  return false;
}

whenSpare(prepareOne);

/** The photo as it is now, with its signature looked for if that is still due and shine is on, which is all it is for. */
async function current(id: string) {
  if (shine.get()) await ensureInk(id);
  return store.get(id);
}

type Prepared = { parts: unknown[]; file: ReturnType<typeof printFile>; claimed?: boolean; dropped?: boolean; share: number; watch?: (share: number) => void };
let prepared: Prepared | null = null;
let sheet = 0;

/** The lossless file is started as soon as the save sheet opens, so that it is usually ready when Save is tapped. */
function losslessOf(photo: Photo) {
  const parts = [photo.renderedKey, photo.size?.width, photo.negative, signatureOf(photo), censorOf(photo), shine.get()];
  if (!prepared || parts.some((part, i) => part !== prepared!.parts[i])) {
    const own = { parts, share: 0 } as Prepared;
    const onShare = (share: number) => { own.share = share; own.watch?.(share); };
    own.file = printFile(photo, { cancellable: true, dropped: () => !!own.dropped, onShare });
    prepared = own;
    own.file.catch(() => { if (prepared === own) prepared = null; });
  }
  return prepared;
}

export async function exportPreview(photo: Photo) {
  const own = sheet;
  if (preparing?.id === photo.id) keepSpare(true);
  else engine.cancelBackground();
  const { blob } = await build(photo, "jpeg", { preview: true });
  current(photo.id).then((latest) => latest && own === sheet ? losslessOf(latest) : undefined).catch((error) => console.warn("Could not prepare the file", error));
  return blob;
}

export function endPreview() {
  sheet++;
  if (prepared && !prepared.claimed) {
    prepared.dropped = true;
    if (!preparing) engine.cancelBackground();
  }
  if (!prepared?.claimed) keepSpare(false);
  prepared = null;
  void engine.releaseSave();
}

/** From now on somebody waits for this file, so closing the sheet no longer stops it. A stop meant for idle work can still hit it, and then it is made once more. */
function claim(photo: Photo, watch?: (share: number) => void) {
  const own = losslessOf(photo);
  own.claimed = true;
  own.watch = watch;
  watch?.(own.share);
  return own.file.catch((error) => {
    if (error instanceof Error && error.message === CANCELLED) return printFile(photo, { onShare: watch });
    throw error;
  });
}

const SLOW_MS = 400;
const REDUCED = "Saved at screen size only. This photo is too large for this device.";

export async function exportPhoto(photo: Photo, kind: ExportKind, watch?: (share: number) => void) {
  const slow = watch ? 0 : setTimeout(() => notify("Saving…"), SLOW_MS), opened = sheet;
  watch?.(0);
  try {
    const latest = kind === "original" ? photo : await current(photo.id) ?? photo;
    const made: SavedPrint & { looks?: string } = await (kind === "png" ? claim(latest, watch) : build(latest, kind));
    clearTimeout(slow);
    const handed = await handOver([made]);
    if (handed === "closed") return;
    if (handed === "tap") return notify("The file is ready. Tap Save again.");
    if (made.looks) await markSaved(latest.id, made.looks).catch((error) => console.warn("Could not mark the photo as saved", error));
    notify(made.reduced ? REDUCED : "Saved.");
  } catch (error) {
    clearTimeout(slow);
    notify(`Export failed: ${errorText(error)}`);
  } finally {
    if (opened !== sheet) void engine.releaseSave();
  }
}
