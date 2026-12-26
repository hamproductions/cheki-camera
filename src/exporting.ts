import { Zip, ZipPassThrough } from "fflate";
import { engine } from "./engine/client";
import { surfaceOf } from "./effects/surface";
import { PRINT_PROFILES } from "./imaging/profiles";
import { takenAt } from "./photoFile";
import { safeSave } from "./safeBase";
import { ensureInk, queue } from "./queue";
import { store } from "./store";
import { analysisKey, censorNeedsReview, censorOf, Photo, photoState, signatureOf } from "./types";
import { download, errorText, notify } from "./ui/dom";

export type ExportKind = "jpeg" | "png" | "original";

const SHINE_KEY = "cheki-camera.shine";

export const shine = {
  get: () => localStorage.getItem(SHINE_KEY) !== "off",
  set: (on: boolean) => localStorage.setItem(SHINE_KEY, on ? "on" : "off")
};

function baseName(photo: Photo) {
  const date = new Date(photo.createdAt / 1000);
  const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((v) => String(v).padStart(2, "0")).join("-");
  return `cheki-${day}-${store.all().findIndex((p) => p.id === photo.id) + 1}`;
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

type File = { blob: Blob; name: string; reduced?: boolean };

/** The saved file: rendered again from the original at full size. The PNG has no lossy step on the way. */
async function build(photo: Photo, kind: ExportKind, preview = false, name = baseName(photo)): Promise<File> {
  if (kind === "original") return { blob: photo.original, name: `${name}-original.${extension(photo.original.type)}` };
  if (photoState(photo) !== "ready") throw new Error("Wait for this photo to finish processing.");
  const safe = await safeSave(photo);
  if (!safe || !photo.size) throw new Error("Crop this photo first.");
  const taken = preview ? null : await takenAt(photo.original, photo.createdAt / 1000);
  const saved = await engine.save({ ...safe, preview, type: `image/${kind}`, surface: shine.get() ? surfaceOf(photo) : null, signature: shine.get() ? safe.signature : null, taken, inches: filmInches(photo) });
  return { ...saved, name: `${name}.${kind === "png" ? "png" : "jpg"}` };
}

/** The photo as it is now, with its signature looked for if that is still due. */
async function current(id: string) {
  await ensureInk(id);
  return store.get(id);
}

type Prepared = { parts: unknown[]; file: Promise<File> };
let prepared: Prepared | null = null;
let sheet = 0;

/** The lossless file is started as soon as the save sheet opens, so that it is usually ready when Save is tapped. */
function losslessOf(photo: Photo) {
  const parts = [photo.output, signatureOf(photo), censorOf(photo), shine.get()];
  if (!prepared || parts.some((part, i) => part !== prepared!.parts[i])) {
    const own: Prepared = prepared = { parts, file: build(photo, "png") };
    own.file.catch(() => { if (prepared === own) prepared = null; });
  }
  return prepared.file;
}

export async function exportPreview(photo: Photo) {
  const own = sheet;
  const { blob } = await build(photo, "jpeg", true);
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
    const { blob, name, reduced } = await (kind === "png" ? losslessOf(latest) : build(latest, kind));
    clearTimeout(slow);
    download(blob, name);
    notify(reduced ? REDUCED : "Saved.");
  } catch (error) {
    clearTimeout(slow);
    notify(`Export failed: ${errorText(error)}`);
  }
}

/** A ZIP without the 64-bit extension ends at 4 GB. */
const ZIP_BYTES = 3.5e9;

function openZip() {
  const parts: Blob[] = [];
  let failure: Error | null = null, bytes = 0;
  const zip = new Zip((error, chunk) => {
    if (error) failure = error;
    else parts.push(new Blob([chunk as Uint8Array<ArrayBuffer>]));
  });
  return {
    size: () => bytes,
    add: async ({ blob, name }: File) => {
      const entry = new ZipPassThrough(name);
      zip.add(entry);
      entry.push(new Uint8Array(await blob.arrayBuffer()), true);
      bytes += blob.size;
      if (failure) throw failure;
    },
    close: () => {
      zip.end();
      if (failure) throw failure;
      return new Blob(parts, { type: "application/zip" });
    }
  };
}

const PENDING_MS = 300;

/** The photo as it was last confirmed, once it has finished processing. Changes in an open editor don't count. */
async function confirmed(id: string) {
  while (store.saved(id) && photoState(store.saved(id)!) === "pending" && queue.busy()) await new Promise((resolve) => setTimeout(resolve, PENDING_MS));
  await ensureInk(id);
  return store.saved(id);
}

/** Each photo is read again when its turn comes, so a censor or crop changed meanwhile counts. */
async function zipPhotos(names: Map<string, string>, onProgress: (current: number) => void) {
  let zip = openZip(), files = 0, written = 0, reduced = 0;
  const finish = (last: boolean) => {
    files++;
    download(zip.close(), last && files === 1 ? "cheki-photos.zip" : `cheki-photos-${files}.zip`);
  };
  let index = 0;
  for (const [id, name] of names) {
    onProgress(++index);
    const photo = await confirmed(id);
    if (!photo || censorNeedsReview(photo) || photoState(photo) !== "ready") continue;
    const file = await build(photo, "png", false, name);
    if (zip.size() && zip.size() + file.blob.size > ZIP_BYTES) {
      finish(false);
      zip = openZip();
    }
    await zip.add(file);
    written++;
    if (file.reduced) reduced++;
  }
  if (written) finish(true);
  return { written, reduced };
}

const PROGRESS_MS = 1000;
let zipping = false;

export async function exportZip(photos = store.all()) {
  if (zipping) return;
  if (photos.some(censorNeedsReview)) return notify("Crop changed. Review censor on affected photos before exporting ZIP.");
  const ready = photos.filter((photo) => photoState(photo) === "ready");
  if (!ready.length) return notify("No cropped photos to export yet.");
  let shownAt = -Infinity;
  zipping = true;
  try {
    const { written, reduced } = await zipPhotos(new Map(ready.map((photo) => [photo.id, baseName(photo)])), (count) => {
      if (performance.now() - shownAt < PROGRESS_MS) return;
      shownAt = performance.now();
      notify(`Saving ZIP: ${count} of ${ready.length}`);
    });
    const skipped = photos.length - written;
    const notes = [skipped && `Skipped ${skipped}: no finished crop, or the censor needs a review.`, reduced && `${reduced} at screen size only.`].filter(Boolean);
    notify([`Exported ${written}.`, ...notes].join(" "));
  } catch (error) {
    notify(`ZIP export failed: ${errorText(error)}`);
  } finally {
    void engine.releaseSave();
    zipping = false;
  }
}
