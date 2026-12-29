export function createCanvas(width: number, height: number, colorSpace: PredefinedColorSpace = "srgb") {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext("2d", { colorSpace });
  if (!context) throw new Error("Canvas unavailable");
  return { canvas, context };
}

export function loadImage(url: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Could not load the image"));
    image.src = url;
  });
}

/** Also takes the canvas of a worker, which has another name for the same thing. */
export function canvasBlob(canvas: HTMLCanvasElement | OffscreenCanvas, type = "image/png", quality?: number) {
  if ("convertToBlob" in canvas) return canvas.convertToBlob({ type, quality });
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Could not encode the image"))), type, quality);
  });
}

export function blobDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error("Could not read the image"));
    reader.readAsDataURL(blob);
  });
}

export async function toDataUrl(url: string) {
  return url.startsWith("data:") ? url : blobDataUrl(await (await fetch(url)).blob());
}
