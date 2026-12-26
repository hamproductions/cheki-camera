import { loadOpenCv } from "../imaging/openCvScan";
import type { Quad } from "../imaging/geometry";
import type { RGBAImage } from "../imaging/raster";
import { liveBackend, LiveBackend, withLiveBackend } from "../engine/runtime";
import type { Format, LiveResult } from "../types";
import { createCardFinder } from "./cards";
import { createTargetLock, Sighting } from "./targetLock";
import { createTracker } from "./tracker";

const STALE_MS = 500;
const TRACKING = new URLSearchParams(self.name).get("track") !== "0";

export type LiveDiagnostics = LiveResult & Sighting & { backend: LiveBackend };

let finishedAt = 0;
const finder = createCardFinder();

/** Follows the print between detections once OpenCV is there. It is asked for after the first outline, so that one doesn't wait. */
function createFollower() {
  let tracker: ReturnType<typeof createTracker> | null = null;
  let asked = false;
  return {
    load: () => {
      if (asked) return;
      asked = true;
      setTimeout(() => loadOpenCv().then((cv) => { tracker = createTracker(cv); }, (error) => {
        asked = false;
        console.warn("Tracking unavailable", error);
      }));
    },
    reset: () => tracker?.reset(),
    seed: (source: RGBAImage, quad: Quad) => tracker?.seed(source, quad),
    track: (source: RGBAImage) => tracker?.track(source) ?? null
  };
}

const follower = createFollower();
const target = createTargetLock(follower, (source, calm) => withLiveBackend(() => finder.find(source, calm)), TRACKING);

/** `calm` is set while a print is being processed: the outline goes on following, but the models run rarely. */
export async function detectLiveFrame(source: RGBAImage, mode?: Format, calm = false): Promise<LiveDiagnostics> {
  const started = performance.now();
  const switched = mode !== finder.mode();
  if (switched || started - finishedAt > STALE_MS) {
    target.reset();
    finder.reset(mode);
  }
  const sighting = await target.see(source, calm);
  follower.load();
  finishedAt = performance.now();
  return { ...sighting, format: finder.format(), imageSize: { width: source.width, height: source.height }, ms: finishedAt - started, backend: liveBackend };
}
