import type { Area, BaseParts, CarryInput, EngineRequest, EngineResponse, Format, LiveResult, MergeInput, Negative, Photo, ProcessInput, ProcessResult, SavedFile, SaveInput, SignatureLayer, StageProgress, Look, WrittenPng } from "../types";
import type { Quad } from "../imaging/geometry";
import type { Rect } from "../imaging/innerPhoto";
import type { CensorEdit, CensorStyle } from "../censor/types";
import { EngineStopped, isBreakdown, ModelError } from "./errors";
import { pageReady } from "../isolation";

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; onProgress?: (progress: StageProgress) => void };
type Body = EngineRequest extends infer R ? R extends EngineRequest ? Omit<R, "id"> : never : never;


/** `restMs`: how long it may sit idle before its memory is given back. */
function createLane(options?: WorkerOptions, onLost?: () => void, restMs?: number) {
  let worker: Worker | null = null;
  let stale = false;
  let next = 0, rest = 0;
  const pending = new Map<number, Pending>();

  const retire = () => {
    worker?.terminate();
    worker = null;
  };

  const start = () => {
    const created = new Worker("worker.js", options);
    created.onmessage = ({ data }: MessageEvent<EngineResponse>) => {
      const request = pending.get(data.id);
      if (!request) return;
      if ("progress" in data) return request.onProgress?.(data.progress);
      pending.delete(data.id);
      if (restMs && !pending.size) rest = window.setTimeout(retire, restMs);
      if (!("error" in data)) return request.resolve(data.result);
      if (data.fault) {
        stale = true;
        onLost?.();
      }
      request.reject(data.fault ? new ModelError(data.fault) : new Error(data.error));
    };
    created.onerror = (event) => {
      console.error("Engine crashed", event.message);
      pending.forEach((request) => request.reject(new EngineStopped()));
      pending.clear();
      created.terminate();
      worker = null;
      onLost?.();
    };
    return created;
  };

  const call = async <T>(body: Body, transfer: Transferable[] = [], onProgress?: Pending["onProgress"], signal?: AbortSignal) => {
    await pageReady;
    if (stale && !pending.size) {
      worker?.terminate();
      worker = null;
      stale = false;
    }
    clearTimeout(rest);
    worker ??= start();
    const id = ++next;
    const result = new Promise<T>((resolve, reject) => pending.set(id, { resolve: resolve as (value: unknown) => void, reject, onProgress }));
    worker.postMessage({ ...body, id }, transfer);
    const stop = () => { if (pending.has(id)) worker?.postMessage({ type: "stop", id } satisfies EngineRequest); };
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
    return result;
  };

  /** Without an answer, and in line with the calls. */
  const post = (message: EngineRequest) => void pageReady.then(() => worker?.postMessage(message));

  return { call, post };
}

const WRITER_REST_MS = 15_000;
const still = createLane();
const frames = createLane();
/** Draws small pictures of large photos, one after the other, so that the page never opens one at full size. */
const looks = createLane({ name: "role=look" }, undefined, WRITER_REST_MS);
/** Works beside `still`: looks for signatures, and writes a file while its picture is still being cleaned. */
const writer = createLane({ name: "role=write" }, undefined, WRITER_REST_MS);
const warmed = new Map<string, Promise<null>>();
const live = createLane({ name: "role=live" }, () => warmed.clear());
let outlined = () => {};
/** Settles with the first live outline, or after a while without one. Until then nothing else may compete for the processor. */
let firstOutline: Promise<unknown> = Promise.resolve();
const OUTLINE_WAIT_MS = 8000;

let liveAsked = false;

function warmLive(mode?: Format) {
  const model = mode === "bromide" ? "bromide" : "pose";
  let warm = warmed.get(model);
  if (!warm) {
    warm = live.call<null>({ type: "warm", mode });
    warm.catch(() => warmed.delete(model));
    warmed.set(model, warm);
  }
  if (!liveAsked) {
    liveAsked = true;
    firstOutline = Promise.race([new Promise<void>((resolve) => { outlined = resolve; }), new Promise((resolve) => setTimeout(resolve, OUTLINE_WAIT_MS)), warm.then(() => new Promise(() => {}), () => undefined)]);
  }
  return warm;
}

let jobs = 0;

/** Cleaning that broke down is done once more in a new worker, with less memory and without the graphics chip. Only that try may fall back to the simple filter. */
const twice = <T>(make: (careful: boolean) => Promise<T>) => make(false).catch((error) => {
  if (!isBreakdown(error)) throw error;
  console.warn("Cleaning broke down, trying once more", error);
  return make(true);
});

type Printed = WrittenPng & { look: Promise<Look | null> };

async function saveAlone(input: SaveInput, onProgress?: Pending["onProgress"], signal?: AbortSignal): Promise<Printed> {
  const { blob, look, ...how } = await still.call<SavedFile>({ type: "save", input }, [], onProgress, signal);
  return { ...how, blob: blob!, look: Promise.resolve(look ?? null) };
}

/**
 * The lossless file, composed and packed while its picture is still being cleaned. `signature` may take its time, but
 * both workers hear of the file at once: they have to take several files in the same order, or each waits for the
 * other. If the second worker fails, the first one writes the file alone.
 */
async function saveBeside(input: SaveInput, signature: Promise<Blob | null>, onProgress?: Pending["onProgress"], signal?: AbortSignal): Promise<Printed> {
  const { port1, port2 } = new MessageChannel(), { surface, taken, inches } = input;
  const job = ++jobs;
  const picture = still.call<SavedFile>({ type: "save", input, port: port1, job }, [port1], onProgress, signal), look = picture.then((made) => made.look ?? null);
  const failed = new Promise<never>((_, reject) => picture.catch((error) => {
    writer.post({ type: "unwrite", id: 0, job });
    reject(error);
  }));
  const written = writer.call<WrittenPng>({ type: "write", input: { surface, taken, inches, signature: null }, port: port2, job }, [port2]);
  signature.then((ink) => writer.post({ type: "ink", id: 0, job, signature: ink }), () => writer.post({ type: "unwrite", id: 0, job }));
  look.catch(() => undefined);
  try {
    return { ...await Promise.race([written, failed]), look };
  } catch (error) {
    written.catch(() => undefined);
    still.post({ type: "unwrite", id: 0, job });
    await picture;
    if (signal?.aborted) throw error;
    console.warn("Could not write beside the cleaning, writing afterwards", error);
    return { ...await saveAlone({ ...input, signature: await signature }, onProgress, signal), look };
  }
}

export const engine = {
  process: (input: ProcessInput, onProgress: (progress: StageProgress) => void, signal?: AbortSignal) => still.call<ProcessResult>({ type: "process", input }, [], onProgress, signal),
  /** The photo as JPEGs whose long sides are at most `sides`. */
  look: (original: Blob, sides: number[]) => looks.call<Blob[]>({ type: "look", original, sides }),
  /** The picture inside a RAW file. `small` when the camera stored only a preview. */
  develop: (file: File) => looks.call<{ blob: Blob; small: boolean }>({ type: "develop", file }),
  /** A picture to edit on, no larger than `side`. */
  picture: (source: Blob, side: number) => frames.call<ImageBitmap>({ type: "picture", source, side }),
  effect: (photo: ImageBitmap, style: CensorStyle, strength: number) => frames.call<ImageBitmap>({ type: "effect", photo, style, strength }),
  /** What may be shown of a crop: see `SafeBase`. */
  base: (source: Blob, edit: CensorEdit | null, ink: Blob | null) => frames.call<BaseParts>({ type: "base", source, edit, ink }),
  carry: (photo: CarryInput, result: Pick<ProcessResult, "geometry" | "output">, key: string) => frames.call<Partial<Photo>>({ type: "carry", photo, result, key }),
  live: (frame: ImageBitmap, mode?: Format, calm = false) => live.call<LiveResult>({ type: "live", frame, mode, calm }, [frame]).finally(outlined),
  quick: (frame: ImageBitmap, quad: Quad) => frames.call<Blob>({ type: "quick", frame, quad }, [frame]),
  /** A preview only draws on the stored crop, so it never waits for a print that is being cleaned. */
  save: (input: SaveInput, onProgress?: Pending["onProgress"], signal?: AbortSignal) => input.preview ? frames.call<SavedFile>({ type: "save", input }, [], onProgress) : twice((careful) => still.call<SavedFile>({ type: "save", input: { ...input, careful } }, [], onProgress, signal)),
  /** Part of a picture, without loss. */
  cut: (source: Blob | ImageBitmap, area: Area) => frames.call<Blob>({ type: "cut", source, area }),
  png: (frame: ImageBitmap) => frames.call<Blob>({ type: "png", frame }, [frame]),
  merge: (input: MergeInput) => still.call<Negative | null>({ type: "merge", input }),
  releaseSave: () => still.call<null>({ type: "release" }),
  savePrint: (input: SaveInput, signature: Promise<Blob | null>, onProgress?: Pending["onProgress"], signal?: AbortSignal) => twice(async (careful) => careful ? saveAlone({ ...input, careful, signature: await signature }, onProgress, signal) : saveBeside(input, signature, onProgress, signal)),
  /** `asked`: somebody tapped Find, so even very little ink counts. */
  signature: (image: Blob, window?: Rect | null, asked = false) => writer.call<SignatureLayer | null>({ type: "signature", image, window, asked }),
  warm: (onProgress?: Pending["onProgress"], mode?: Format) => firstOutline.then(() => still.call<null>({ type: "warm", mode }, [], onProgress)),
  /** Gets the second worker ready while the first print is still being processed. */
  warmWriter: () => void writer.call<null>({ type: "warm", mode: "ink" }).catch((error) => console.warn("Could not prepare the signature search", error)),
  warmLive
};
