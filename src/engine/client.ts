import type { EngineRequest, EngineResponse, Format, LiveResult, MergeInput, Negative, ProcessInput, ProcessResult, SavedFile, SaveInput, SignatureLayer, StageProgress } from "../types";
import type { Quad } from "../imaging/geometry";
import type { Rect } from "../imaging/innerPhoto";
import { ModelError } from "./errors";
import { pageReady } from "../isolation";

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; onProgress?: (progress: StageProgress) => void };
type Body = EngineRequest extends infer R ? R extends EngineRequest ? Omit<R, "id"> : never : never;


function createLane(options?: WorkerOptions, onLost?: () => void) {
  let worker: Worker | null = null;
  let stale = false;
  let next = 0;
  const pending = new Map<number, Pending>();

  const start = () => {
    const created = new Worker("worker.js", options);
    created.onmessage = ({ data }: MessageEvent<EngineResponse>) => {
      const request = pending.get(data.id);
      if (!request) return;
      if ("progress" in data) return request.onProgress?.(data.progress);
      pending.delete(data.id);
      if (!("error" in data)) return request.resolve(data.result);
      if (data.fault) {
        stale = true;
        onLost?.();
      }
      request.reject(data.fault ? new ModelError(data.fault) : new Error(data.error));
    };
    created.onerror = (event) => {
      console.error("Engine crashed", event.message);
      pending.forEach((request) => request.reject(new Error("The image engine stopped. Retry to restart it.")));
      pending.clear();
      created.terminate();
      worker = null;
      onLost?.();
    };
    return created;
  };

  const call = async <T>(body: Body, transfer: Transferable[] = [], onProgress?: Pending["onProgress"]) => {
    await pageReady;
    if (stale && !pending.size) {
      worker?.terminate();
      worker = null;
      stale = false;
    }
    worker ??= start();
    const id = ++next;
    const result = new Promise<T>((resolve, reject) => pending.set(id, { resolve: resolve as (value: unknown) => void, reject, onProgress }));
    worker.postMessage({ ...body, id }, transfer);
    return result;
  };

  return { call, post: (message: EngineRequest) => worker?.postMessage(message) };
}

const still = createLane();
const frames = createLane();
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

export const engine = {
  process: (input: ProcessInput, onProgress: (progress: StageProgress) => void) => still.call<ProcessResult>({ type: "process", input }, [], onProgress),
  live: (frame: ImageBitmap, mode?: Format, calm = false) => live.call<LiveResult>({ type: "live", frame, mode, calm }, [frame]).finally(outlined),
  quick: (frame: ImageBitmap, quad: Quad) => frames.call<Blob>({ type: "quick", frame, quad }, [frame]),
  /** A preview only draws on the stored crop, so it never waits for a print that is being cleaned. */
  save: (input: SaveInput, onProgress?: Pending["onProgress"]) => (input.preview ? frames : still).call<SavedFile>({ type: "save", input }, [], onProgress),
  png: (frame: ImageBitmap) => frames.call<Blob>({ type: "png", frame }, [frame]),
  merge: (input: MergeInput) => still.call<Negative | null>({ type: "merge", input }),
  releaseSave: () => still.call<null>({ type: "release" }),
  signature: (image: Blob, window?: Rect | null) => still.call<SignatureLayer | null>({ type: "signature", image, window }),
  warm: (onProgress?: Pending["onProgress"], mode?: Format) => firstOutline.then(() => still.call<null>({ type: "warm", mode }, [], onProgress)),
  warmLive,
  cancelBackground: () => still.post({ type: "cancel", id: 0 })
};
