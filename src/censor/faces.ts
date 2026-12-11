import type { Face, FaceRequest, FaceResponse } from "./types";

type Pending = { resolve: (faces: Face[]) => void; reject: (error: Error) => void; onProgress: (progress: number) => void };

const WORKER_URL = "/face-worker.js";
const pending = new Map<number, Pending>();
let worker: Worker | null = null;
let next = 0;

function start() {
  const created = new Worker(WORKER_URL);
  created.onmessage = ({ data }: MessageEvent<FaceResponse>) => {
    const request = pending.get(data.id);
    if (!request) return;
    if ("progress" in data) return request.onProgress(data.progress);
    pending.delete(data.id);
    if ("error" in data) request.reject(new Error(data.error));
    else request.resolve(data.faces);
  };
  created.onerror = (event) => {
    console.error("Face worker crashed", event.message);
    pending.forEach((request) => request.reject(new Error("The face detector stopped")));
    pending.clear();
    created.terminate();
    worker = null;
  };
  return created;
}

export function detectFaces(image: Blob, onProgress: (progress: number) => void) {
  worker ??= start();
  const request: FaceRequest = { id: ++next, image };
  const result = new Promise<Face[]>((resolve, reject) => pending.set(request.id, { resolve, reject, onProgress }));
  worker.postMessage(request);
  return result;
}
