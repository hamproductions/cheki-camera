export function createCanvas(width: number, height: number, colorSpace: PredefinedColorSpace = "srgb") {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext("2d", { colorSpace });
  if (!context) throw new Error("Couldn't show the photo. Close other tabs, then try again.");
  return { canvas, context };
}

/** Loaded and decoded, so that showing it doesn't hold the page up. */
export async function loadImage(url: string) {
  const image = new Image();
  const loaded = new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("Couldn't open the photo."));
  });
  image.src = url;
  await loaded;
  await image.decode().catch(() => undefined);
  return image;
}

/** Also takes the canvas of a worker, which has another name for the same thing. */
export function canvasBlob(canvas: HTMLCanvasElement | OffscreenCanvas, type = "image/png", quality?: number) {
  if ("convertToBlob" in canvas) return canvas.convertToBlob({ type, quality });
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Couldn't create the photo file. Close other tabs, then try again."))), type, quality);
  });
}

export function blobDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error("Couldn't read the photo."));
    reader.readAsDataURL(blob);
  });
}

export async function toDataUrl(url: string) {
  return url.startsWith("data:") ? url : blobDataUrl(await (await fetch(url)).blob());
}
