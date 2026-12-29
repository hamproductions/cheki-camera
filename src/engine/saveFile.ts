import { censorLayer } from "../censor/render";
import { createFoil } from "../effects/render";
import { OUTPUT_QUALITY } from "../imaging/finishPrint";
import { downscale, RGBAImage } from "../imaging/raster";
import { exifOf, withExif } from "../photoFile";
import type { Look, SavedFile, SaveInput, Size } from "../types";
import { CANCELLED, checkpoint } from "./background";
import { readPixels, toJpeg, toThumbnail } from "./codec";
import { ModelError } from "./errors";
import { renderFullSize } from "./fullSize";
import { createPngWriter } from "./png";
import { context2d, pngExtras, stripSender } from "./strips";
import { report } from "./progress";

const ROWS = 256;
const PREVIEW_SIDE = 1600;
/** One canvas has to hold a whole JPEG, and Safari allows this much. The PNG has no such limit. */
const MAX_JPEG_PIXELS = 4096 * 4096;
const JPEG_QUALITY = 0.97;

type Picture = { image: RGBAImage; colorSpace: PredefinedColorSpace; reduced?: boolean; full?: boolean; rough?: boolean };

let held: { key: string; picture: Promise<Picture> } | null = null;

export async function releaseSave() {
  held = null;
  return null;
}

const stored = async (blob: Blob, side?: number): Promise<Picture> => ({ image: await readPixels(blob, side), colorSpace: "srgb" });

type OnRows = (image: RGBAImage, ready: number) => void;

async function finished({ full, output, look, careful }: SaveInput, onRows?: OnRows): Promise<Picture> {
  let reduced = false, rough = false;
  const made = full && await renderFullSize(full, { enlarge: !!look, careful }, onRows).then((print) => { rough = !print && !!look; return print; }, (error) => {
    if (error instanceof Error && error.message === CANCELLED || error instanceof ModelError) throw error;
    console.warn("Could not render the full size, saving the stored crop", error);
    reduced = true;
    rough = !!look;
    return null;
  });
  return made ? { ...made, colorSpace: full!.colorSpace, full: true } : { ...await stored(output), reduced, rough };
}

function pictureFor(input: SaveInput, onRows?: OnRows) {
  if (input.preview) return stored(input.output, PREVIEW_SIDE);
  if (input.background) return finished(input, onRows);
  if (held?.key !== input.key) held = { key: input.key, picture: finished(input, onRows) };
  const own = held;
  own.picture.catch(() => { if (held === own) held = null; });
  return own.picture;
}

/** The stored crop made again from the full size, at its old size so that everything placed on it still fits. */
async function lookOf({ image: made, colorSpace, full, rough }: Picture, size?: Size | null): Promise<Look | null> {
  if (!size || !full || rough) return null;
  const image = made.width * made.height > MAX_JPEG_PIXELS ? downscale(made, Math.sqrt(MAX_JPEG_PIXELS)).image : made;
  const whole = context2d(image.width, image.height, colorSpace), small = context2d(size.width, size.height, "srgb");
  whole.putImageData(new ImageData(image.data as Uint8ClampedArray<ArrayBuffer>, image.width, image.height, { colorSpace }), 0, 0);
  small.imageSmoothingQuality = "high";
  small.drawImage(whole.canvas, 0, 0, size.width, size.height);
  const stored = small.getImageData(0, 0, size.width, size.height);
  const [output, thumb] = await Promise.all([toJpeg(stored, OUTPUT_QUALITY / 100), toThumbnail(stored)]);
  return { output, thumb };
}

const cleanerLook = (picture: Picture, size: SaveInput["look"]) => lookOf(picture, size).catch((error) => {
  console.warn("Could not make the cleaner picture for the screen", error);
  return null;
});

/** Makes the picture and hands its rows on as they get ready, for another worker to write the file meanwhile. */
export async function sendPicture(input: SaveInput, port: MessagePort, job: number): Promise<SavedFile> {
  const sender = stripSender(port, job);
  try {
    const colorSpace = input.full?.colorSpace ?? "srgb", picture = await pictureFor(input, (image, ready) => sender.rows(image, ready, colorSpace));
    sender.rows(picture.image, picture.image.height, picture.colorSpace);
    await sender.drained();
    const how = { reduced: !!picture.reduced, rough: !!picture.rough };
    sender.done(how);
    return { blob: null, ...how, look: await cleanerLook(picture, input.look) };
  } catch (error) {
    sender.failed(error);
    throw error;
  } finally {
    sender.close();
  }
}

/** The finished file: the picture's own pixels with the censor and the shine on top, a strip at a time. */
export async function saveFile(input: SaveInput): Promise<SavedFile> {
  const picture = await pictureFor(input), { image, colorSpace, reduced = false, rough = false } = picture;
  const look = await cleanerLook(picture, input.look);
  if (input.lookOnly) return { blob: input.output, reduced, rough, look };
  const { width, height, data } = image;
  const started = performance.now();
  const { type, edit, signature, surface, taken, inches } = input;
  const cover = edit && await censorLayer(image, edit, colorSpace);
  const foil = surface && await createFoil(width, height, surface, signature, colorSpace);
  const strip = cover || foil ? context2d(width, ROWS, colorSpace) : null;
  const pixels = (top: number, rows: number) => {
    const rgba = data.subarray(top * width * 4, (top + rows) * width * 4) as Uint8ClampedArray<ArrayBuffer>;
    if (!strip) return rgba;
    strip.putImageData(new ImageData(rgba, width, rows, { colorSpace }), 0, 0);
    strip.setTransform(1, 0, 0, 1, 0, -top);
    if (cover) strip.drawImage(cover, 0, 0, width, height);
    foil?.draw(strip as unknown as CanvasRenderingContext2D, top);
    strip.resetTransform();
    return strip.getImageData(0, 0, width, rows).data;
  };

  if (type === "image/png") {
    const png = createPngWriter(width, height, await pngExtras(input, image, colorSpace));
    for (let top = 0; top < height; top += ROWS) {
      await checkpoint();
      await png.write(pixels(top, Math.min(ROWS, height - top)));
      report("encode", top / height);
    }
    foil?.close();
    const blob = await png.finish();
    console.info(`[save] composed and written in ${Math.round(performance.now() - started)} ms`);
    return { blob, reduced, rough, look };
  }

  const scale = Math.min(1, Math.sqrt(MAX_JPEG_PIXELS / (width * height)));
  const whole = context2d(Math.round(width * scale), Math.round(height * scale), colorSpace);
  whole.imageSmoothingQuality = "high";
  const piece = context2d(width, ROWS, colorSpace);
  for (let top = 0; top < height; top += ROWS) {
    const rows = Math.min(ROWS, height - top);
    const rgba = new ImageData(pixels(top, rows), width, rows, { colorSpace });
    if (scale === 1) {
      whole.putImageData(rgba, 0, top);
      continue;
    }
    const from = Math.round(top * scale), to = Math.round((top + rows) * scale);
    piece.putImageData(rgba, 0, 0);
    whole.drawImage(piece.canvas, 0, 0, width, rows, 0, from, whole.canvas.width, to - from);
  }
  foil?.close();
  const jpeg = await whole.canvas.convertToBlob({ type, quality: JPEG_QUALITY });
  const exif = taken && exifOf(taken, inches && Math.max(width, height) / inches);
  return { blob: exif ? await withExif(jpeg, exif) : jpeg, reduced, rough, look };
}
