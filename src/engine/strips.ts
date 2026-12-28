import type { PngInput, WrittenPng } from "../types";
import { createFoil } from "../effects/render";
import type { RGBAImage } from "../imaging/raster";
import { exifOf } from "../photoFile";
import { colourChunks, createPngWriter, PngChunk } from "./png";

const ROWS = 256;

/** What the worker that cleans a print hands to the one that writes it. A second `size` starts the picture over. */
type Message =
  | { size: { width: number; height: number }; colorSpace: PredefinedColorSpace }
  | { rows: Uint8ClampedArray<ArrayBuffer> }
  | { done: Omit<WrittenPng, "blob"> }
  | { failed: string };

export function context2d(width: number, height: number, colorSpace: PredefinedColorSpace) {
  const context = new OffscreenCanvas(width, height).getContext("2d", { colorSpace, willReadFrequently: true });
  if (!context) throw new Error("Canvas unavailable");
  return context;
}

/** Sends finished rows of a picture on, while the rest of it is still being made. */
export function stripSender(port: MessagePort) {
  let sending: RGBAImage | null = null, sent = 0;
  const post = (message: Message, transfer: Transferable[] = []) => port.postMessage(message, transfer);
  return {
    rows: (image: RGBAImage, ready: number, colorSpace: PredefinedColorSpace) => {
      const { width, height, data } = image;
      if (image !== sending) {
        sending = image;
        sent = 0;
        post({ size: { width, height }, colorSpace });
      }
      for (; sent < ready; sent = Math.min(ready, sent + ROWS)) {
        const rows = data.slice(sent * width * 4, Math.min(ready, sent + ROWS) * width * 4) as Uint8ClampedArray<ArrayBuffer>;
        post({ rows }, [rows.buffer]);
      }
    },
    done: (how: Omit<WrittenPng, "blob">) => post({ done: how }),
    failed: (error: unknown) => post({ failed: error instanceof Error ? error.message : String(error) })
  };
}

let stop: ((error: Error) => void) | null = null;

/** Gives up the file being written, for when nobody sends its rows any more. */
export const stopWriting = (reason: string) => stop?.(new Error(reason));

/** Date, colours and real size of the print, as they go into the file. */
export async function pngExtras({ taken, inches }: Pick<PngInput, "taken" | "inches">, { width, height }: { width: number; height: number }, colorSpace: PredefinedColorSpace) {
  const extras: PngChunk[] = await colourChunks(colorSpace), density = inches && Math.max(width, height) / inches;
  if (density) {
    const bytes = new Uint8Array(9), view = new DataView(bytes.buffer), perMetre = Math.round(density / 0.0254);
    view.setUint32(0, perMetre);
    view.setUint32(4, perMetre);
    bytes[8] = 1;
    extras.push({ type: "pHYs", data: bytes });
  }
  if (taken) extras.push({ type: "eXIf", data: exifOf(taken, density) });
  return extras;
}

async function openFile(input: PngInput, size: { width: number; height: number }, colorSpace: PredefinedColorSpace) {
  const { width, height } = size;
  const foil = input.surface && await createFoil(width, height, input.surface, input.signature, colorSpace);
  const strip = foil && context2d(width, ROWS, colorSpace), png = createPngWriter(width, height, await pngExtras(input, size, colorSpace));
  let top = 0;
  return {
    write: async (rows: Uint8ClampedArray<ArrayBuffer>) => {
      const count = rows.length / (width * 4);
      let shown = rows as Uint8ClampedArray;
      if (strip) {
        strip.putImageData(new ImageData(rows, width, count, { colorSpace }), 0, 0);
        strip.setTransform(1, 0, 0, 1, 0, -top);
        foil.draw(strip as unknown as CanvasRenderingContext2D, top);
        strip.resetTransform();
        shown = strip.getImageData(0, 0, width, count).data;
      }
      top += count;
      await png.write(shown);
    },
    finish: async () => {
      if (top !== height) throw new Error("The picture is incomplete.");
      return png.finish();
    },
    close: () => foil?.close()
  };
}

/** Composes and packs the PNG from rows that arrive one after the other. */
export async function writePng(input: PngInput, port: MessagePort): Promise<WrittenPng> {
  const waiting: Message[] = [], started = performance.now();
  let wake = () => {}, broken: Error | null = null, file: Awaited<ReturnType<typeof openFile>> | null = null;
  stop = (error) => { broken = error; wake(); };
  port.onmessage = ({ data }: MessageEvent<Message>) => { waiting.push(data); wake(); };
  try {
    for (;;) {
      if (!waiting.length && !broken) await new Promise<void>((resolve) => { wake = resolve; });
      if (broken) throw broken;
      const message = waiting.shift();
      if (!message) continue;
      if ("failed" in message) throw new Error(message.failed);
      if ("size" in message) {
        file?.close();
        file = await openFile(input, message.size, message.colorSpace);
      } else if ("rows" in message) await file!.write(message.rows);
      else {
        const blob = await file!.finish();
        console.info(`[save] written beside the cleaning, open for ${Math.round(performance.now() - started)} ms`);
        return { blob, ...message.done };
      }
    }
  } finally {
    stop = null;
    file?.close();
    port.close();
  }
}
