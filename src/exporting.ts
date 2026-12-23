import { Zip, ZipPassThrough } from "fflate";
import { renderFoilImage } from "./effects/render";
import { glossArea, surfaceOf } from "./effects/surface";
import { safeBase } from "./safeBase";
import { store } from "./store";
import { censorNeedsReview, Photo, photoState } from "./types";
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

async function encode(blob: Blob, type = "image/png") {
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
  bitmap.close();
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((png) => png ? resolve(png) : reject(new Error("Could not encode image")), type, 0.95));
}

async function build(photo: Photo, kind: ExportKind): Promise<[Blob, string]> {
  const name = baseName(photo);
  if (kind === "original") return [photo.original, `${name}-original.${extension(photo.original.type)}`];
  if (photoState(photo) !== "ready") throw new Error("Wait for this photo to finish processing.");
  const base = await safeBase(photo);
  if (!base) throw new Error("Crop this photo first.");
  const { image } = base;
  const surface = surfaceOf(photo);
  const shiny = shine.get() && (!!base.signature || !!glossArea(surface));
  const type = kind === "png" ? "image/png" : "image/jpeg";
  const file = `${name}.${kind === "png" ? "png" : "jpg"}`;
  if (shiny) return [await renderFoilImage({ base, pattern: "metallic", surface, type, quality: 0.95 }), file];
  return [image.type === type ? image : await encode(image, type), file];
}

export async function exportPreview(photo: Photo) {
  return (await build(photo, "jpeg"))[0];
}

export async function exportPhoto(photo: Photo, kind: ExportKind) {
  try {
    download(...await build(photo, kind));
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
    zipping = false;
  }
}
