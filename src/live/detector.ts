import { detectChekiQuads } from "../imaging/chekiVision";
import { loadOpenCv } from "../imaging/openCvScan";
import type { RGBAImage } from "../imaging/raster";
import { liveBackend, LiveBackend, withLiveBackend } from "../engine/runtime";
import type { LiveResult } from "../types";
import { createTargetLock, Sighting } from "./targetLock";
import { createTracker } from "./tracker";

const STALE_MS = 500;
const TRACKING = new URLSearchParams(self.name).get("track") !== "0";

export type LiveDiagnostics = LiveResult & Sighting & { backend: LiveBackend };

let lock: Promise<ReturnType<typeof createTargetLock>> | undefined;
let finishedAt = 0;

const createLock = async () => createTargetLock(createTracker(await loadOpenCv()), (source) => withLiveBackend(() => detectChekiQuads(source)), TRACKING);

export async function detectLiveFrame(source: RGBAImage): Promise<LiveDiagnostics> {
  const started = performance.now();
  const target = await (lock ??= createLock().catch((error) => {
    lock = undefined;
    throw error;
  }));
  if (started - finishedAt > STALE_MS) target.reset();
  const sighting = await target.see(source);
  finishedAt = performance.now();
  return { ...sighting, imageSize: { width: source.width, height: source.height }, ms: finishedAt - started, backend: liveBackend };
}
