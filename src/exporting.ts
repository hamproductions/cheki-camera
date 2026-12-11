import { Zip, ZipPassThrough } from "fflate";
import { renderFoilImage } from "./effects/render";
import { surfaceOf } from "./effects/surface";
import { processedPhoto, signatureMask } from "./processedPhoto";
import { store } from "./store";
import { censorNeedsReview, Photo, photoState } from "./types";
import { download, errorText, notify, urlFor } from "./ui/dom";

export type ExportKind = "jpeg" | "png" | "original" | "foil-png";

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
  const image = await processedPhoto(photo);
  if (!image) throw new Error("Crop this photo first.");
  if (kind === "jpeg") return [image.type === "image/jpeg" ? image : await encode(image, "image/jpeg"), `${name}.jpg`];
  if (kind === "png") return [await encode(image), `${name}.png`];
  const signature = await signatureMask(photo);
  const options = { imageUrl: urlFor(image), signatureUrl: signature ? urlFor(signature) : null, pattern: "metallic" as const, surface: surfaceOf(photo) };
  return [await renderFoilImage(options), `${name}-foil.png`];
}

export async function exportPreview(photo: Photo, reflection: boolean) {
  return (await build(photo, reflection ? "foil-png" : "png"))[0];
}

export async function exportPhoto(photo: Photo, kind: ExportKind) {
  try {
    download(...await build(photo, kind));
  } catch (error) {
    notify(`Export failed: ${errorText(error)}`);
  }
}

async function zipPhotos(photos: Photo[]) {
  const parts: Blob[] = [];
  let failure: Error | null = null;
  const zip = new Zip((error, chunk) => {
    if (error) failure = error;
    else parts.push(new Blob([chunk as Uint8Array<ArrayBuffer>]));
  });
  for (const photo of photos) {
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

export async function exportZip(photos = store.all()) {
  if (photos.some(censorNeedsReview)) return notify("Crop changed. Review censor on affected photos before exporting ZIP.");
  const ready = photos.filter((photo) => photoState(photo) === "ready");
  const skipped = photos.length - ready.length;
  if (!ready.length) return notify("No cropped photos to export yet.");
  try {
    download(await zipPhotos(ready), "cheki-photos.zip");
    notify(skipped ? `Exported ${ready.length}. Skipped ${skipped} without a finished crop.` : `Exported ${ready.length}.`);
  } catch (error) {
    notify(`ZIP export failed: ${errorText(error)}`);
  }
}
