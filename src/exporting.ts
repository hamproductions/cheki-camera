import { CANCELLED } from "./engine/background";
import { engine } from "./engine/client";
import { surfaceOf } from "./effects/surface";
import { PRINT_PROFILES } from "./imaging/profiles";
import { takenAt } from "./photoFile";
import { safeSave } from "./safeBase";
import { handOver } from "./handOver";
import { crispKey, files, FILTER } from "./fileCache";
import { makePrint, queue } from "./queue";
import { ensureInk, inkDue } from "./signatures";
import { editing, keepSpare, mayContinue, spareOn, stopSpare, whenSpare } from "./spare";
import { roomLeft, store } from "./store";
import { analysisKey, CENSOR_REVIEW, censorNeedsReview, censorOf, Look, Photo, photoState, SaveInput, signatureOf } from "./types";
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

/** `unrefined`: the file is done, but the cleaner picture for the screen was given up. */
export type SavedPrint = { blob: Blob; name: string; reduced?: boolean; rough?: boolean; unrefined?: boolean };

/** Saved, but worth saving again: only the cleaning failed. A photo too large for this device gets no better. */
export const withGrain = ({ rough, reduced }: SavedPrint) => !!rough && !reduced;

/** The photo is not the one any more that the file was started for. */
export class PhotoChanged extends Error {}

/** The stored crop still shows the first quick version, which the cleaner one replaces as soon as it was made. */
const roughLook = (photo: Photo) => !!photo.size && !!photo.geometry && photo.crisp !== crispKey(photo.renderedKey) && !!JSON.parse(photo.renderedKey).enhance;

/** Swaps the stored crop, and only that: whatever else changed meanwhile stays, and another crop is left alone. */
const refine = ({ id, renderedKey, geometry }: Photo, look?: Look | null) => store.keep(id, (current) => current.renderedKey === renderedKey && String(current.geometry) === String(geometry) ? { crisp: crispKey(renderedKey), ...look } : {});

type BuildOptions = { preview?: boolean; background?: boolean; lookOnly?: boolean; shiny?: boolean; signal?: AbortSignal; onShare?: (share: number) => void; /** The same photo once its signature was looked for, when that is still under way. */ settled?: Promise<Photo> | null };

/** The saved file: rendered again from the original at full size. The PNG has no lossy step on the way. */
async function build(photo: Photo, kind: ExportKind, { preview = false, background = false, lookOnly = false, shiny = shine.get(), signal, onShare, settled = null }: BuildOptions = {}): Promise<SavedPrint> {
  const name = await baseName(photo);
  if (kind === "original") return { blob: photo.original, name: `${name}-original.${extension(photo.original.type)}` };
  if (photoState(photo) !== "ready") throw new Error("Wait for this photo to finish processing.");
  const beside = kind === "png" && !preview && !lookOnly && !censorOf(photo) && !!photo.geometry && !!photo.size;
  if (settled && !beside) photo = await settled;
  const safe = await safeSave(photo);
  if (!safe || !photo.size) throw new Error("Crop this photo first.");
  const taken = preview ? null : await takenAt(photo.original, photo.createdAt / 1000);
  const surface = shiny ? surfaceOf(photo) : null, inches = filmInches(photo);
  if (background && !mayContinue() || signal?.aborted) throw new Error(CANCELLED);
  const due = !preview && roughLook(photo);
  const input: SaveInput = { ...safe, look: due ? photo.size : null, preview, background, lookOnly, type: `image/${kind}`, surface, signature: shiny ? safe.signature : null, taken, inches }, share = ({ fraction }: { fraction: number }) => onShare?.(fraction);
  const signature = settled ? settled.then(safeSave).then((latest) => shiny && latest ? latest.signature : null) : Promise.resolve(input.signature);
  const { look, blob, ...saved } = await (beside ? engine.savePrint(input, signature, share, signal) : engine.save(input, share, signal));
  if (!blob) throw new Error("No file was made.");
  if (!preview) markCleaning(photo, !!saved.rough);
  /** Somebody who waits for the file gets it first. */
  const refined = due && !saved.rough && !saved.reduced && Promise.resolve(look).then((cleaner) => {
    if (!cleaner) throw new Error("No cleaner picture was made.");
    return editing() ? undefined : refine(photo, cleaner);
  }).then(() => false, (error) => {
    if (error instanceof Error && error.message === CANCELLED) return true;
    console.warn("Could not store the cleaner picture", error);
    markCleaning(photo, true);
    return false;
  });
  const unrefined = background && !!await refined;
  return { ...saved, blob, unrefined, name: `${name}.${kind === "png" ? "png" : "jpg"}` };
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
  const shiny = shine.get(), settled = shiny && inkDue(photo) ? settle(photo) : null;
  if (settled) return printUnsettled(photo, settled, options);
  const looks = await looksKey(photo, shiny), key = await fileKey(photo, shiny), blob = await files.get(photo.id, key);
  if (blob) return { blob, name: `${await baseName(photo)}.png`, looks };
  const taken = await takeOver(photo, Promise.resolve(key), options);
  if (taken) return { ...taken, looks };
  const made = await build(photo, "png", { ...options, shiny });
  await keepFile(photo.id, key, made);
  return { ...made, looks };
}

async function keepFile(id: string, key: string, { blob, rough, reduced }: SavedPrint) {
  if (!rough && !reduced && store.get(id) && await roomLeft(FILES_SHARE)) await files.put({ id, key, blob }).catch((error) => console.warn("Could not keep the file", error));
}

/** The file that is being made of this photo anyway, when it turns out to be the one that is wanted. */
async function takeOver({ id }: Photo, key: Promise<string>, { onShare }: BuildOptions) {
  const own = preparing;
  if (own?.id !== id) return null;
  own.watch = onShare;
  onShare?.(own.share);
  const [is, wanted] = await Promise.all([own.key.catch(() => ""), key]);
  if (is !== wanted) {
    keepSpare(false);
    return null;
  }
  return own.file.catch((error) => {
    if (error instanceof Error && error.message === CANCELLED) return null;
    throw error;
  });
}

/** The photo once its signature was looked for. An edit in between makes it another picture, so the work is given up. */
async function settle(photo: Photo) {
  await ensureInk(photo.id);
  const now = store.saved(photo.id);
  if (!now || photoState(now) !== "ready" || JSON.stringify(now.settings) !== JSON.stringify(photo.settings) || now.renderedKey !== photo.renderedKey || now.size?.width !== photo.size?.width || String(now.geometry) !== String(photo.geometry) || censorOf(now) !== censorOf(photo)) throw new PhotoChanged("The photo changed. Save it again.");
  return now;
}

/** The lossless file of a photo whose signature is still being looked for. It is cleaned meanwhile, and named when the signature is known. */
async function printUnsettled(photo: Photo, settled: Promise<Photo>, options: BuildOptions) {
  const key = settled.then((now) => fileKey(now, true));
  key.catch(() => undefined);
  const made = await takeOver(photo, key, options) ?? await build(photo, "png", { ...options, shiny: true, settled });
  const now = await settled;
  await keepFile(photo.id, await key, made);
  return { ...made, looks: await looksKey(now, true) };
}

export const isSaved = async (photo: Photo) => !!photo.saved && photo.saved === await looksKey(photo);

/** Remembers that this very version was saved. Its file stays until the next visit, in case the browser swallowed the download. */
export const markSaved = (id: string, looks: string) => store.keep(id, { saved: looks });

/** The file being made while the app is idle. Opening the save sheet of the same photo takes it over instead of starting again. */
let preparing: { id: string; /** Known as soon as the signature is. */ key: Promise<string>; file: Promise<SavedPrint>; share: number; watch?: (share: number) => void } | null = null;

/** Versions that could not be made or stored. Trying again would repeat the work for nothing. */
const unmade = new Set<string>();
/** Prints whose cleaning failed, twice in a row each. The person hears of it, and it is tried again when they ask, come back or are online again. */
const uncleaned = new Set<string>();
const cleaningOf = ({ id, renderedKey }: Photo) => `${id}|${renderedKey}`;
const cleaningHeard = new Set<() => void>();

export const onCleaning = (listener: () => void) => { cleaningHeard.add(listener); };

function markCleaning(photo: Photo, failed: boolean) {
  if (uncleaned.has(cleaningOf(photo)) === failed) return;
  if (failed) uncleaned.add(cleaningOf(photo));
  else {
    uncleaned.delete(cleaningOf(photo));
    for (const version of unmade) if (version.startsWith(`${photo.id}|`)) unmade.delete(version);
  }
  cleaningHeard.forEach((listener) => listener());
}

/** Whether the picture on screen still has its grain: it is being taken out, or that failed. */
export const cleaningState = (photo: Photo) => photoState(photo) !== "ready" || censorNeedsReview(photo) || !roughLook(photo) ? null : uncleaned.has(cleaningOf(photo)) ? "failed" : "due";

export function cleanAgain() {
  if (!uncleaned.size) return;
  uncleaned.clear();
  unmade.clear();
  cleaningHeard.forEach((listener) => listener());
  void queue.run();
}

addEventListener("online", cleanAgain);
document.addEventListener("visibilitychange", () => { if (!document.hidden) cleanAgain(); });

/**
 * Makes the lossless file of the open print, so that saving only has to hand it over, and the cleaner picture on screen
 * with it. True when there may be more to do.
 */
async function prepareFile(photo: Photo, signal: AbortSignal) {
  if (censorNeedsReview(photo)) return false;
  const room = await roomLeft(FILES_SHARE), shiny = shine.get(), first = await fileKey(photo, shiny), version = `${photo.id}|${first}`;
  if (unmade.has(version)) return false;
  try {
    const wanted = room && files.keyOf(photo.id) !== first && !await isSaved(photo);
    if (!wanted && !roughLook(photo)) return false;
    const onShare = (share: number) => { if (preparing) { preparing.share = share; preparing.watch?.(share); } };
    const settled = wanted && shiny && inkDue(photo) ? settle(photo) : null, key = settled ? settled.then((now) => fileKey(now, shiny)) : Promise.resolve(first);
    key.catch(() => undefined);
    const file = build(photo, "png", { background: true, lookOnly: !wanted, shiny, signal, onShare, settled });
    preparing = wanted ? { id: photo.id, key, file, share: 0 } : null;
    const { blob, reduced, rough, unrefined } = await file;
    const now = store.get(photo.id);
    if (reduced || rough) unmade.add(`${photo.id}|${await key}`);
    if (reduced || rough || !unrefined && now && now.renderedKey === photo.renderedKey && roughLook(now) && !editing()) unmade.add(version);
    if (now && unmade.has(version) && now.renderedKey === photo.renderedKey && roughLook(now)) markCleaning(now, true);
    if (!reduced && !rough && wanted && now) await files.put({ id: photo.id, key: await key, blob });
  } catch (error) {
    if (error instanceof PhotoChanged) return true;
    if (error instanceof Error && error.message === CANCELLED) return false;
    unmade.add(version);
    markCleaning(photo, true);
    console.warn("Could not prepare a file", error);
  } finally {
    preparing = null;
    keepSpare(false);
  }
  return true;
}

whenSpare(prepareFile);

const enlarging = new Map<string, Promise<unknown>>();

/** Whoever started it may give it up while somebody else still waits, who then starts it again. */
const ENLARGE_TRIES = 3;

/** The size of the file follows the stored crop, so a small print is enlarged before it is saved, once for everyone who waits. */
export async function ensureLarge(id: string, signal?: AbortSignal) {
  for (let i = 0; i < ENLARGE_TRIES; i++) {
    const photo = store.saved(id);
    if (signal?.aborted || !photo?.upscaleDue || photoState(photo) !== "ready") return;
    const running = enlarging.get(id) ?? spareOn(id) ?? makePrint(photo, undefined, { enlarge: true, signal }).finally(() => enlarging.delete(id));
    if (running !== spareOn(id)) enlarging.set(id, running);
    await running;
  }
}

/** The photo as it is now, with its signature looked for if that is still due and shine is on, which is all it is for. */
async function current(id: string) {
  if (shine.get()) await ensureInk(id);
  return store.saved(id);
}

const DUE = "due";

type Prepared = { id: string; parts: unknown[]; file: ReturnType<typeof printFile>; claimed?: boolean; stop: AbortController; share: number; watch?: (share: number) => void };
let prepared: Prepared | null = null;
let sheet = 0;

const partsOf = (photo: Photo) => [photo.renderedKey, photo.size?.width, photo.negative, censorOf(photo), shine.get(), inkDue(photo) ? DUE : signatureOf(photo)];

/** Whether the file being made for the sheet is still the right one. If it was started while the signature was being looked for, it has it by now. */
const stillFits = (photo: Photo) => prepared?.id === photo.id && partsOf(photo).every((part, i) => part === prepared!.parts[i] || prepared!.parts[i] === DUE);

/** The lossless file is started as soon as the save sheet opens, so that it is usually ready when Save is tapped. */
function losslessOf(photo: Photo) {
  const parts = partsOf(photo);
  if (!prepared || !stillFits(photo)) {
    if (prepared && !prepared.claimed) prepared.stop.abort();
    const own = { id: photo.id, parts, share: 0, stop: new AbortController() } as Prepared;
    const onShare = (share: number) => { own.share = share; own.watch?.(share); };
    own.file = printFile(photo, { signal: own.stop.signal, onShare });
    prepared = own;
    own.file.catch(() => { if (prepared === own) prepared = null; });
    queue.yieldTo(own.file);
  }
  return prepared;
}

/** What the open save sheet had started before anybody tapped Save. */
let opening = new AbortController();

export async function exportPreview(photo: Photo) {
  const own = sheet;
  opening.abort();
  const { signal } = opening = new AbortController();
  if (spareOn(photo.id)) keepSpare(true);
  else if (!stillFits(photo)) stopSpare();
  const { blob } = await build(photo, "jpeg", { preview: true });
  void ensureLarge(photo.id, signal).then(() => {
    const latest = store.get(photo.id);
    if (latest && own === sheet && !signal.aborted) losslessOf(latest);
  });
  return blob;
}

export function endPreview() {
  sheet++;
  opening.abort();
  if (prepared && !prepared.claimed) prepared.stop.abort();
  if (!prepared?.claimed) keepSpare(false);
  prepared = null;
  void engine.releaseSave();
}

const PENDING_MS = 200;

/** The photo as it is by now, once it has finished processing. */
async function finished(id: string): Promise<Photo> {
  const pending = () => { const photo = store.saved(id); return photo && photoState(photo) === "pending"; };
  void queue.run();
  while (pending()) await new Promise((resolve) => setTimeout(resolve, PENDING_MS));
  await ensureLarge(id);
  if (pending()) return finished(id);
  const photo = store.saved(id);
  if (!photo) throw new Error("This photo is no longer available.");
  if (photo.error) throw new Error(photo.error);
  if (photoState(photo) === "corners") throw new Error("No print found. Set the corners first.");
  return photo;
}

const printNow = async (id: string, options: BuildOptions) => printFile(await finished(id), options);

/** From now on somebody waits for this file, so closing the sheet no longer stops it. A stop meant for idle work can still hit it, and then it is made once more. */
function claim(photo: Photo, watch?: (share: number) => void) {
  const own = losslessOf(photo);
  own.claimed = true;
  own.watch = watch;
  watch?.(own.share);
  return own.file.catch((error) => {
    if (error instanceof PhotoChanged) return printNow(photo.id, { onShare: watch });
    if (error instanceof Error && error.message === CANCELLED) return printFile(photo, { onShare: watch });
    throw error;
  });
}

type Made = SavedPrint & { looks?: string };

/** Faces may have been hidden while the file was made, so it only leaves the app when it still shows the photo as it is. */
async function upToDate(id: string, kind: "jpeg" | "png", made: Made, from: Photo, watch?: (share: number) => void): Promise<Made> {
  const now = store.saved(id);
  if (!now) return made;
  if (censorNeedsReview(now)) throw new Error(CENSOR_REVIEW);
  if (kind === "jpeg" ? now.renderedKey === from.renderedKey && censorOf(now)?.mask === censorOf(from)?.mask : made.looks === await looksKey(now)) return made;
  const photo = await finished(id);
  return upToDate(id, kind, await (kind === "png" ? printFile(photo, { onShare: watch }) : build(photo, kind)), photo, watch);
}

const SLOW_MS = 400;
const REDUCED = "Saved at a reduced size. This photo is too large for this device.";
const REDUCED_ROUGH = "Saved at a reduced size, with the grain left in. This photo is too large for this device.";
const ROUGH = "Saved, but the grain couldn't be removed. Try saving again later.";

export async function exportPhoto(photo: Photo, kind: ExportKind, watch?: (share: number) => void) {
  const slow = watch ? 0 : setTimeout(() => notify("Saving…"), SLOW_MS), opened = sheet;
  watch?.(0);
  try {
    const waits = kind !== "original" && (photoState(photo) === "pending" || photo.upscaleDue), done = waits ? await finished(photo.id) : photo;
    const latest = (kind === "jpeg" ? await current(photo.id) : store.saved(photo.id)) ?? done;
    const making: Promise<Made> = kind === "png" ? claim(latest, watch) : build(latest, kind);
    if (kind === "jpeg") queue.yieldTo(making);
    const made = kind === "original" ? await making : await upToDate(photo.id, kind, await making, latest, watch);
    clearTimeout(slow);
    const handed = await handOver([made]);
    if (handed === "closed") return;
    if (handed === "tap") return notify("The file is ready. Tap Save again.");
    /** The next tap makes it anew instead of handing over the same grain. */
    if (made.rough) {
      prepared = null;
      void engine.releaseSave();
    }
    if (made.looks && !withGrain(made)) await markSaved(latest.id, made.looks).catch((error) => console.warn("Could not mark the photo as saved", error));
    notify(made.reduced ? made.rough ? REDUCED_ROUGH : REDUCED : made.rough ? ROUGH : "Saved.");
  } catch (error) {
    clearTimeout(slow);
    notify(`Couldn't save the photo. Try again. (${errorText(error)})`);
  } finally {
    if (opened !== sheet) void engine.releaseSave();
  }
}
