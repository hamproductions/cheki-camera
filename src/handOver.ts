import { download } from "./ui/dom";

type Named = { blob: Blob; name: string };

/** iPads call themselves Macs, but Macs have no touch screen. */
const APPLE_TOUCH = /iPhone|iPad|iPod/.test(navigator.userAgent) || navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
/** Chrome loses downloads that start too close together. */
const DOWNLOAD_GAP_MS = 400;

const asFile = ({ blob, name }: Named) => new File([blob], name, { type: blob.type });

/**
 * On iPhone and iPad the share sheet puts any number of pictures into Photos at once ("Save 20 Images"), while a
 * download ends up in Files. Everywhere else downloads are the direct way: Android's galleries show that folder, and
 * its share sheet takes 10 files at most and has no entry that saves them.
 */
export const sharesToPhotos = () => {
  try {
    return APPLE_TOUCH && !!navigator.canShare?.({ files: [new File([new Uint8Array(1)], "cheki.png", { type: "image/png" })] });
  } catch {
    return false;
  }
};

export type Handed = "shared" | "downloaded" | "closed" | "tap";

/** Gives files to the device. "closed" means the share sheet was dismissed, "tap" that it needs a fresh tap to open. */
export async function handOver(files: Named[], sharing = sharesToPhotos()): Promise<Handed> {
  if (sharing) {
    try {
      await navigator.share({ files: files.map(asFile) });
      return "shared";
    } catch (error) {
      const name = error instanceof DOMException ? error.name : "";
      if (name === "AbortError") return "closed";
      if (name === "NotAllowedError" || name === "InvalidStateError") return "tap";
      console.warn("Sharing failed, downloading instead", error);
    }
  }
  for (const [i, { blob, name }] of files.entries()) {
    if (i) await new Promise((resolve) => setTimeout(resolve, DOWNLOAD_GAP_MS));
    download(blob, name);
  }
  return "downloaded";
}
