import { ChekiDetectionResult, MIN_CONFIDENCE } from "../imaging/chekiModel";
import type { Quad } from "../imaging/geometry";
import { quadOverlap } from "../imaging/quadOverlap";
import type { RGBAImage } from "../imaging/raster";
import type { createTracker } from "./tracker";

const REACQUIRE_MS = 600;
const REACQUIRE_COST_RATIO = 4;
const TRACKED_OVERLAP = 0.8;
const LAST_SEEN_OVERLAP = 0.5;
const HOLD_MS = 700;

type Follower = ReturnType<typeof createTracker>;
type Detect = (source: RGBAImage) => Promise<ChekiDetectionResult[]>;
type Target = { id: number; quad: Quad; missedAt: number | null };

export type Sighting = { quad: Quad | null; method: "detected" | "tracked"; target: number | null; prints: Quad[] };

export function createTargetLock(follower: Follower, detect: Detect, persist: boolean, now = () => performance.now()) {
  let target: Target | null = null;
  let acquired = 0;
  let detectedAt = 0;
  let detectMs = 0;
  let prints: Quad[] = [];

  const reset = () => {
    target = null;
    follower.reset();
  };

  const see = async (source: RGBAImage): Promise<Sighting> => {
    const predicted = target ? follower.track(source) : null;
    if (target && predicted) {
      target.quad = predicted;
      if (target.missedAt === null && now() - detectedAt < Math.max(REACQUIRE_MS, detectMs * REACQUIRE_COST_RATIO)) return { quad: predicted, method: "tracked", target: target.id, prints };
    }
    const detecting = now();
    const cards = (await detect(source)).filter((card) => card.confidence >= MIN_CONFIDENCE);
    detectedAt = now();
    detectMs = detectedAt - detecting;
    prints = cards.map((card) => card.outer);
    if (target) {
      const last = target.quad;
      const [match] = cards.map(({ outer }) => ({ quad: outer, overlap: quadOverlap(outer, last) })).sort((a, b) => b.overlap - a.overlap);
      if (match && match.overlap >= (predicted ? TRACKED_OVERLAP : LAST_SEEN_OVERLAP)) {
        target.quad = match.quad;
        target.missedAt = null;
        follower.seed(source, match.quad);
        return { quad: match.quad, method: "detected", target: target.id, prints };
      }
      target.missedAt ??= detecting;
      if (detectedAt - target.missedAt < HOLD_MS) return { quad: null, method: "detected", target: target.id, prints };
      reset();
    }
    const quad = cards[0]?.outer ?? null;
    if (quad && persist) {
      target = { id: ++acquired, quad, missedAt: null };
      follower.seed(source, quad);
    }
    return { quad, method: "detected", target: target?.id ?? null, prints };
  };

  return { see, reset };
}
