import type { EngineRequest, EngineResponse, Format, LiveResult, MergeInput, Negative, ProcessInput, ProcessResult, SavedFile, SaveInput, SignatureLayer, StageProgress } from "../types";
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
let liveWarm: Promise<unknown> = Promise.resolve();

function warmLive(mode?: Format) {
  const model = mode === "bromide" ? "bromide" : "pose";
  let warm = warmed.get(model);
  if (!warm) {
    warm = live.call<null>({ type: "warm", mode });
    warm.catch(() => warmed.delete(model));
    warmed.set(model, warm);
  }
  return liveWarm = warm;
}

export const engine = {
  process: (input: ProcessInput, onProgress: (progress: StageProgress) => void) => still.call<ProcessResult>({ type: "process", input }, [], onProgress),
  live: (frame: ImageBitmap, mode?: Format) => live.call<LiveResult>({ type: "live", frame, mode }, [frame]),
  save: (input: SaveInput) => still.call<SavedFile>({ type: "save", input }),
  png: (frame: ImageBitmap) => frames.call<Blob>({ type: "png", frame }, [frame]),
  merge: (input: MergeInput) => still.call<Negative | null>({ type: "merge", input }),
  releaseSave: () => still.call<null>({ type: "release" }),
  signature: (image: Blob) => still.call<SignatureLayer | null>({ type: "signature", image }),
  warm: (onProgress?: Pending["onProgress"], mode?: Format) => liveWarm.catch(() => undefined).then(() => still.call<null>({ type: "warm", mode }, [], onProgress)),
  warmLive,
  cancelBackground: () => still.post({ type: "cancel", id: 0 })
};
