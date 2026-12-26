import { Zip, ZipPassThrough } from "fflate";
import { canvasBlob } from "./effects/canvas";
import { drawFoil } from "./effects/render";
import { surfaceOf } from "./effects/surface";
import { PRINT_PROFILES } from "./imaging/profiles";
import { takenAt, withDetails } from "./photoFile";
import { releaseFull, safeFull } from "./safeBase";
import { store } from "./store";
import { analysisKey, censorNeedsReview, censorOf, Photo, photoState, signatureOf } from "./types";
import { download, errorText, notify } from "./ui/dom";

export type ExportKind = "jpeg" | "png" | "original";

const JPEG_QUALITY = 0.97;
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

/** The saved file: rendered again from the original at full size, and encoded exactly once. */
async function build(photo: Photo, kind: ExportKind): Promise<[Blob, string]> {
  const name = baseName(photo);
  if (kind === "original") return [photo.original, `${name}-original.${extension(photo.original.type)}`];
  if (photoState(photo) !== "ready") throw new Error("Wait for this photo to finish processing.");
  const full = await safeFull(photo);
  if (!full) throw new Error("Crop this photo first.");
  const { canvas } = full;
  if (shine.get()) await drawFoil(full, surfaceOf(photo));
  const inches = filmInches(photo), long = Math.max(canvas.width, canvas.height);
  const encoded = await canvasBlob(canvas, kind === "png" ? "image/png" : "image/jpeg", JPEG_QUALITY);
  canvas.width = canvas.height = 0;
  if (kind === "png") return [encoded, `${name}.png`];
  return [await withDetails(encoded, await takenAt(photo.original, photo.createdAt / 1000), inches && long / inches), `${name}.jpg`];
}

type Prepared = { parts: unknown[]; file: ReturnType<typeof build> };
let prepared: Prepared | null = null;

/** The JPEG shown in the save sheet is the file that gets saved, so it is built once. */
function jpegOf(photo: Photo) {
  const parts = [photo.output, signatureOf(photo), censorOf(photo), shine.get()];
  if (!prepared || parts.some((part, i) => part !== prepared!.parts[i])) {
    const own: Prepared = prepared = { parts, file: build(photo, "jpeg") };
    own.file.catch(() => { if (prepared === own) prepared = null; });
  }
  return prepared.file;
}

export const exportPreview = async (photo: Photo) => (await jpegOf(photo))[0];

export function endPreview() {
  prepared = null;
  releaseFull();
}

export async function exportPhoto(photo: Photo, kind: ExportKind) {
  try {
    download(...await (kind === "jpeg" ? jpegOf(photo) : build(photo, kind)));
  } catch (error) {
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
    const [blob, name] = await build(photo, "jpeg");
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
    releaseFull();
    zipping = false;
  }
}
