import { applyHomography, isConvexQuad, Point, polygonArea, Quad } from "../imaging/geometry";
import type { RGBAImage } from "../imaging/raster";

const MAX_FEATURES = 120;
const MIN_FEATURES = 12;
const REFRESH_FEATURES = 40;
const FEATURE_QUALITY = 0.01;
const FEATURE_SPACING = 5;
const LK_WINDOW = 21;
const LK_LEVELS = 3;
const LK_STOP = [3, 20, 0.03];
const MAX_ROUND_TRIP = 1;
const RANSAC_ERROR = 2;
const MIN_SURVIVORS = 0.5;
const MIN_INLIERS = 0.7;
const MIN_SPREAD = 0.2;
const MAX_AREA_STEP = 1.25;
const OUTSIDE_MARGIN = 0.1;

type State = { gray: any; points: any; quad: Quad };

function boundsArea(points: Point[]) {
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
  return (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
}

const toPoints = (mat: any): Point[] => Array.from({ length: mat.rows }, (_, i) => ({ x: mat.data32F[i * 2], y: mat.data32F[i * 2 + 1] }));

export function createTracker(cv: any) {
  let state: State | null = null;

  const pointMat = (points: Point[]) => cv.matFromArray(points.length, 1, cv.CV_32FC2, points.flatMap((p) => [p.x, p.y]));

  const grayOf = ({ width, height, data }: RGBAImage) => {
    const rgba = new cv.Mat(height, width, cv.CV_8UC4);
    rgba.data.set(data);
    const gray = new cv.Mat();
    cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
    rgba.delete();
    return gray;
  };

  const featuresIn = (gray: any, quad: Quad) => {
    const mask = cv.Mat.zeros(gray.rows, gray.cols, cv.CV_8UC1);
    const outline = cv.matFromArray(4, 1, cv.CV_32SC2, quad.flatMap((p) => [Math.round(p.x), Math.round(p.y)]));
    const found = new cv.Mat();
    cv.fillConvexPoly(mask, outline, new cv.Scalar(255));
    cv.goodFeaturesToTrack(gray, found, MAX_FEATURES, FEATURE_QUALITY, FEATURE_SPACING, mask);
    mask.delete();
    outline.delete();
    return found;
  };

  const reset = () => {
    state?.gray.delete();
    state?.points.delete();
    state = null;
  };

  const keep = (gray: any, points: any, quad: Quad) => {
    reset();
    if (points.rows >= MIN_FEATURES) state = { gray, points, quad };
    else {
      gray.delete();
      points.delete();
    }
  };

  const follow = ({ gray, points, quad }: State, next: any) => {
    const mats = Array.from({ length: 6 }, () => new cv.Mat());
    const [ahead, status, error, back, backStatus, backError] = mats;
    const window = new cv.Size(LK_WINDOW, LK_WINDOW);
    const stop = new cv.TermCriteria(...LK_STOP);
    try {
      cv.calcOpticalFlowPyrLK(gray, next, points, ahead, status, error, window, LK_LEVELS, stop);
      cv.calcOpticalFlowPyrLK(next, gray, ahead, back, backStatus, backError, window, LK_LEVELS, stop);
      const from = toPoints(points), to = toPoints(ahead), returned = toPoints(back);
      const good = from.map((_, i) => i).filter((i) => status.data[i] && backStatus.data[i] && Math.hypot(returned[i].x - from[i].x, returned[i].y - from[i].y) <= MAX_ROUND_TRIP);
      if (good.length < Math.max(MIN_FEATURES, from.length * MIN_SURVIVORS)) return null;
      const source = pointMat(good.map((i) => from[i])), target = pointMat(good.map((i) => to[i])), inlierMask = new cv.Mat();
      const transform = cv.findHomography(source, target, cv.RANSAC, RANSAC_ERROR, inlierMask);
      const matrix: number[] = transform.empty() ? [] : Array.from(transform.data64F);
      const inliers = good.filter((_, i) => inlierMask.data[i]).map((i) => to[i]);
      [source, target, inlierMask, transform].forEach((mat) => mat.delete());
      if (!matrix.length || inliers.length < Math.max(MIN_FEATURES, good.length * MIN_INLIERS)) return null;
      const moved = quad.map((p) => applyHomography(matrix, p)) as Quad;
      const growth = polygonArea(moved) / polygonArea(quad);
      const inside = moved.every((p) => p.x >= -next.cols * OUTSIDE_MARGIN && p.x <= next.cols * (1 + OUTSIDE_MARGIN) && p.y >= -next.rows * OUTSIDE_MARGIN && p.y <= next.rows * (1 + OUTSIDE_MARGIN));
      if (!inside || !isConvexQuad(moved) || !(growth <= MAX_AREA_STEP && growth >= 1 / MAX_AREA_STEP) || boundsArea(inliers) < boundsArea(moved) * MIN_SPREAD) return null;
      return { quad: moved, inliers };
    } finally {
      mats.forEach((mat) => mat.delete());
    }
  };

  return {
    reset,
    seed: (source: RGBAImage, quad: Quad) => {
      const gray = grayOf(source);
      keep(gray, featuresIn(gray, quad), quad);
    },
    track: (source: RGBAImage): Quad | null => {
      if (!state || state.gray.cols !== source.width || state.gray.rows !== source.height) return null;
      const gray = grayOf(source);
      const result = follow(state, gray);
      if (!result) {
        gray.delete();
        reset();
        return null;
      }
      keep(gray, result.inliers.length < REFRESH_FEATURES ? featuresIn(gray, result.quad) : pointMat(result.inliers), result.quad);
      return result.quad;
    }
  };
}
