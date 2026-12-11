import type { EngineRequest, EngineResponse, Format, LiveResult, ProcessInput, ProcessResult, SignatureLayer, StageProgress } from "../types";
import { ModelError } from "./errors";

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; onProgress?: (progress: StageProgress) => void };
type Body = EngineRequest extends infer R ? R extends EngineRequest ? Omit<R, "id"> : never : never;

const CONTROL_WAIT_MS = 3000;
const controlled = new Promise<unknown>((resolve) => {
  const serviceWorker = navigator.serviceWorker;
  if (!serviceWorker || serviceWorker.controller) return resolve(null);
  serviceWorker.addEventListener("controllerchange", resolve, { once: true });
  setTimeout(resolve, CONTROL_WAIT_MS);
});

let worker: Worker | null = null;
let stale = false;
let next = 0;
const pending = new Map<number, Pending>();

function start() {
  const created = new Worker("/worker.js");
  created.onmessage = ({ data }: MessageEvent<EngineResponse>) => {
    const request = pending.get(data.id);
    if (!request) return;
    if ("progress" in data) return request.onProgress?.(data.progress);
    pending.delete(data.id);
    if (!("error" in data)) return request.resolve(data.result);
    stale ||= !!data.fault;
    request.reject(data.fault ? new ModelError(data.fault) : new Error(data.error));
  };
  created.onerror = (event) => {
    console.error("Engine crashed", event.message);
    pending.forEach((request) => request.reject(new Error("The image engine stopped. Retry to restart it.")));
    pending.clear();
    created.terminate();
    worker = null;
  };
  return created;
}

async function call<T>(body: Body, transfer: Transferable[] = [], onProgress?: Pending["onProgress"]) {
  await controlled;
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
}

export const engine = {
  process: (input: ProcessInput, onProgress: (progress: StageProgress) => void) => call<ProcessResult>({ type: "process", input }, [], onProgress),
  live: (frame: ImageBitmap, mode?: Format) => call<LiveResult>({ type: "live", frame, mode }, [frame]),
  signature: (image: Blob) => call<SignatureLayer | null>({ type: "signature", image }),
  warm: (onProgress?: Pending["onProgress"]) => call<null>({ type: "warm" }, [], onProgress)
};
