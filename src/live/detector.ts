import { loadOpenCv } from "../imaging/openCvScan";
import type { RGBAImage } from "../imaging/raster";
import { liveBackend, LiveBackend, withLiveBackend } from "../engine/runtime";
import type { Format, LiveResult } from "../types";
import { createCardFinder } from "./cards";
import { createTargetLock, Sighting } from "./targetLock";
import { createTracker } from "./tracker";

const STALE_MS = 500;
const TRACKING = new URLSearchParams(self.name).get("track") !== "0";

export type LiveDiagnostics = LiveResult & Sighting & { backend: LiveBackend };

let lock: Promise<ReturnType<typeof createTargetLock>> | undefined;
let finishedAt = 0;
const finder = createCardFinder();

const createLock = async () => createTargetLock(createTracker(await loadOpenCv()), (source) => withLiveBackend(() => finder.find(source)), TRACKING);

export async function detectLiveFrame(source: RGBAImage, mode?: Format): Promise<LiveDiagnostics> {
  const started = performance.now();
  const target = await (lock ??= createLock().catch((error) => {
    lock = undefined;
    throw error;
  }));
  const switched = mode !== finder.mode();
  if (switched || started - finishedAt > STALE_MS) {
    target.reset();
    finder.reset(mode);
  }
  const sighting = await target.see(source);
  finishedAt = performance.now();
  return { ...sighting, format: finder.format(), imageSize: { width: source.width, height: source.height }, ms: finishedAt - started, backend: liveBackend };
}
