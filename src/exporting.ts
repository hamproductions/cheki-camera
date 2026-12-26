import { Zip, ZipPassThrough } from "fflate";
import { engine } from "./engine/client";
import { surfaceOf } from "./effects/surface";
import { PRINT_PROFILES } from "./imaging/profiles";
import { takenAt } from "./photoFile";
import { safeSave } from "./safeBase";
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

/** Long side in inches of the film a print was recognised as, so the file knows its real size. */
function filmInches(photo: Photo) {
  const { format, photoOnly } = photo.settings;
  const kind = photo.analyses[analysisKey(photo.settings)]?.kind;
  const film = format === "cheki" && !photoOnly && PRINT_PROFILES.find((profile) => profile.kind === kind);
  return film ? Math.max(film.width, film.height) / 25.4 : null;
}

/** The saved file: rendered again from the original at full size. The PNG has no lossy step on the way. */
async function build(photo: Photo, kind: ExportKind, preview = false): Promise<[Blob, string]> {
  const name = baseName(photo);
  if (kind === "original") return [photo.original, `${name}-original.${extension(photo.original.type)}`];
  if (photoState(photo) !== "ready") throw new Error("Wait for this photo to finish processing.");
  const safe = await safeSave(photo);
  if (!safe || !photo.size) throw new Error("Crop this photo first.");
  const taken = preview ? null : await takenAt(photo.original, photo.createdAt / 1000);
  const blob = await engine.save({ ...safe, preview, type: `image/${kind}`, surface: shine.get() ? surfaceOf(photo) : null, signature: shine.get() ? safe.signature : null, taken, inches: filmInches(photo) });
  return [blob, `${name}.${kind === "png" ? "png" : "jpg"}`];
}

type Prepared = { parts: unknown[]; file: ReturnType<typeof build> };
let prepared: Prepared | null = null;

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
  const [blob] = await build(photo, "jpeg", true);
  losslessOf(photo).catch((error) => console.warn("Could not prepare the file", error));
  return blob;
}

export function endPreview() {
  prepared = null;
  void engine.releaseSave();
}

const SLOW_MS = 400;

export async function exportPhoto(photo: Photo, kind: ExportKind) {
  const slow = setTimeout(() => notify("Saving…"), SLOW_MS);
  try {
    const file = await (kind === "png" ? losslessOf(photo) : build(photo, kind));
    clearTimeout(slow);
    download(...file);
    notify("Saved.");
  } catch (error) {
    clearTimeout(slow);
    notify(`Export failed: ${errorText(error)}`);
  }
}

async function zipPhotos(photos: Photo[], onProgress: (current: number) => void) {
  const parts: Blob[] = [];
  let failure: Error | null = null;
  const zip = new Zip((error, chunk) => {
    if (error) failure = error;
    else parts.push(new Blob([chunk as Uint8Array<ArrayBuffer>]));
  });
  for (const [index, photo] of photos.entries()) {
    onProgress(index + 1);
    const [blob, name] = await build(photo, "png");
    const entry = new ZipPassThrough(name);
    zip.add(entry);
    entry.push(new Uint8Array(await blob.arrayBuffer()), true);
    if (failure) throw failure;
  }
  zip.end();
  if (failure) throw failure;
  return new Blob(parts, { type: "application/zip" });
}

const PROGRESS_MS = 1000;
let zipping = false;

export async function exportZip(photos = store.all()) {
  if (zipping) return;
  if (photos.some(censorNeedsReview)) return notify("Crop changed. Review censor on affected photos before exporting ZIP.");
  const ready = photos.filter((photo) => photoState(photo) === "ready");
  const skipped = photos.length - ready.length;
  if (!ready.length) return notify("No cropped photos to export yet.");
  let shownAt = -Infinity;
  zipping = true;
  try {
    download(await zipPhotos(ready, (current) => {
      if (performance.now() - shownAt < PROGRESS_MS) return;
      shownAt = performance.now();
      notify(`Saving ZIP: ${current} of ${ready.length}`);
    }), "cheki-photos.zip");
    notify(skipped ? `Exported ${ready.length}. Skipped ${skipped} without a finished crop.` : `Exported ${ready.length}.`);
  } catch (error) {
    notify(`ZIP export failed: ${errorText(error)}`);
  } finally {
    void engine.releaseSave();
    zipping = false;
  }
}
