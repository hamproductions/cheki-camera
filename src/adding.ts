import { engine } from "./engine/client";
import type { Quad } from "./imaging/geometry";
import { looks } from "./looks";
import { isRaw } from "./photoFile";
import { queue } from "./queue";
import { isPrivate, StorageRefused } from "./storable";
import { store } from "./store";
import { BLANK, DEFAULT_SETTINGS, Format, Photo } from "./types";
import { notify } from "./ui/dom";

export type FailedShot = { original: Blob; format?: Format; quad: Quad | null; full: boolean; /** Why a photo that could be read is not there: the browser stores none, or something went wrong. */ unstored?: "refused" | "failed" };

let added = 0;

const newPhoto = (original: Blob, format: Format | undefined, quad: Quad | null, first?: Blob): Photo => ({
  id: crypto.randomUUID(),
  createdAt: Date.now() * 1000 + (added++ % 1000),
  original,
  thumb: first ?? BLANK,
  settings: { ...DEFAULT_SETTINGS, ...(format && { format }), quad },
  formatChosen: !!format || !!quad,
  extracted: !!quad,
  analyses: {},
  plain: null,
  output: null,
  signature: null,
  renderedKey: "",
  error: ""
});

/** `first`: a picture of it that is there already. `onIds` hears at once which photos these became. */
type How = { format?: Format; quads?: (Quad | null)[]; first?: Blob; onIds?: (ids: string[]) => void };

const isFull = (error: unknown) => error instanceof DOMException && error.name === "QuotaExceededError";

/** Shows all photos at once, then stores them. Those that can't be read or stored disappear again and come back as failed. */
async function addAll(originals: Blob[], { format, quads = [null], first, onIds }: How): Promise<FailedShot[]> {
  const photos = originals.flatMap((original) => quads.map((quad) => newPhoto(original, format, quad, first))), known = isPrivate();
  if (!photos.length) return [];
  const stored = store.addAll(photos);
  onIds?.(photos.map(({ id }) => id));
  void queue.run();
  const failed = await Promise.all(photos.map(async ({ id, original, settings: { quad } }, i): Promise<FailedShot[]> => {
    const written = stored[i].then(() => null, (error: unknown) => error ?? new Error("Not stored"));
    if (!await looks.read(id)) {
      await store.remove(id).catch((error) => console.warn("Could not remove an unreadable file", error));
      return [{ original, format, quad, full: false }];
    }
    const error = await written;
    if (!error) return [];
    console.warn("Could not store photo", error);
    return [{ original, format, quad, full: isFull(error), unstored: error instanceof StorageRefused ? "refused" : "failed" }];
  }));
  if (isPrivate() && !known) notify("You're in private browsing. Closing it deletes these photos.");
  return failed.flat();
}

/** A RAW file holds a developed picture, which is taken out first, outside the page. */
async function addRaw(file: File, how: How) {
  try {
    const { blob, small } = await engine.develop(file);
    if (small) notify("This RAW file only contains a small preview. For full quality, import the JPEG from your camera.");
    return await addAll([blob], how);
  } catch (error) {
    console.warn("Could not open this RAW file", error);
    return [{ original: file, format: how.format, quad: null, full: false }];
  }
}

export async function addPhotos(blobs: Blob[], how: How = {}) {
  navigator.storage?.persist?.().catch(() => false);
  const raw = blobs.filter(isRaw);
  return (await Promise.all([addAll(blobs.filter((blob) => !isRaw(blob)), how), ...raw.map((file) => addRaw(file, how))])).flat();
}
