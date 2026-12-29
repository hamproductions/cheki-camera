import type { PngInput, WrittenPng } from "../types";
import { createFoil } from "../effects/render";
import type { RGBAImage } from "../imaging/raster";
import { exifOf } from "../photoFile";
import { CANCELLED, checkpoint } from "./background";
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
  if (!context) throw new Error("Couldn't show the photo. Close other tabs, then try again.");
  return context;
}

const dropped = new Set<number>();
const senders = new Map<number, () => void>();

/** Strips on their way at once. The rest waits in the picture itself, so that it never lies in memory twice. */
const AHEAD = 6, DRAIN_CHECK_MS = 60;

/** Sends finished rows of a picture on, while the rest of it is still being made. The writer answers each strip it is done with. */
export function stripSender(port: MessagePort, job: number) {
  let sending: RGBAImage | null = null, sent = 0, finished = 0, open = 0, dead = dropped.has(job), wake = () => {};
  const post = (message: Message, transfer: Transferable[] = []) => port.postMessage(message, transfer);
  const push = () => {
    if (!sending || dead) return;
    const { width, data } = sending;
    for (; sent < finished && open < AHEAD; sent = Math.min(finished, sent + ROWS), open++) {
      const rows = data.slice(sent * width * 4, Math.min(finished, sent + ROWS) * width * 4) as Uint8ClampedArray<ArrayBuffer>;
      post({ rows }, [rows.buffer]);
    }
  };
  port.onmessage = () => {
    open--;
    push();
    wake();
  };
  const quit = () => {
    dead = true;
    wake();
  };
  senders.set(job, quit);
  return {
    rows: (image: RGBAImage, ready: number, colorSpace: PredefinedColorSpace) => {
      if (image !== sending) {
        sending = image;
        sent = 0;
        post({ size: { width: image.width, height: image.height }, colorSpace });
      }
      finished = ready;
      push();
    },
    /** Waits until every row was sent. A cancel or the end of the writer ends the wait. */
    drained: async () => {
      while (sent < finished && !dead) {
        await new Promise<void>((resolve) => { wake = resolve; setTimeout(resolve, DRAIN_CHECK_MS); });
        await checkpoint();
      }
    },
    close: () => { senders.delete(job); },
    done: (how: Omit<WrittenPng, "blob">) => post({ done: how }),
    failed: (error: unknown) => post({ failed: error instanceof Error ? error.message : String(error) })
  };
}

let active: { job: number; stop: (error: Error) => void; wake: () => void } | null = null;
/** The signature of each file, which may be found only after its turn has come. */
const inks = new Map<number, Blob | null>();

export function bringInk(job: number, signature: Blob | null) {
  if (dropped.has(job)) return;
  inks.set(job, signature);
  if (active?.job === job) active.wake();
}

/** Gives up one file: in the worker that writes it, even before its turn, and in the one that sends its rows. */
export function stopWriting(job: number) {
  dropped.add(job);
  inks.delete(job);
  senders.get(job)?.();
  if (active?.job === job) active.stop(new Error(CANCELLED));
}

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
export async function writePng(input: PngInput, port: MessagePort, job: number): Promise<WrittenPng> {
  if (dropped.has(job)) {
    port.close();
    throw new Error(CANCELLED);
  }
  const waiting: Message[] = [], started = performance.now();
  let wake = () => {}, broken: Error | null = null, file: Awaited<ReturnType<typeof openFile>> | null = null;
  active = { job, stop: (error) => { broken = error; wake(); }, wake: () => wake() };
  port.onmessage = ({ data }: MessageEvent<Message>) => { waiting.push(data); wake(); };
  try {
    for (;;) {
      if ((!waiting.length || !inks.has(job)) && !broken) await new Promise<void>((resolve) => { wake = resolve; });
      if (broken) throw broken;
      if (!inks.has(job)) continue;
      const message = waiting.shift();
      if (!message) continue;
      if ("failed" in message) throw new Error(message.failed);
      if ("size" in message) {
        file?.close();
        file = await openFile({ ...input, signature: inks.get(job) ?? null }, message.size, message.colorSpace);
      } else if ("rows" in message) {
        await file!.write(message.rows);
        port.postMessage(null);
      } else {
        const blob = await file!.finish();
        console.info(`[save] written beside the cleaning, open for ${Math.round(performance.now() - started)} ms`);
        return { blob, ...message.done };
      }
    }
  } finally {
    active = null;
    inks.delete(job);
    file?.close();
    port.close();
  }
}
