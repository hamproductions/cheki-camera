import { detectInnerPhoto, inferPrintProfile, InnerPhoto, profileTurns, Rect, uprightTurns } from "./innerPhoto";
import { Quad, quadAspect, quadSides } from "./geometry";
import { cropWindow } from "./innerSnap";
import { detectPrint, PrintDetection } from "./printDetect";
import { matchProfile, PRINT_PROFILES, PrintKind, PrintProfile } from "./profiles";
import { cropImage, downscale, RGBAImage, rotateQuarterTurns, warpQuad } from "./raster";

export type ScanResult = {
  detection: PrintDetection;
  kind: PrintKind;
  /** Rectified, upright print; null when the quad could not be warped. */
  print: RGBAImage | null;
  inner: InnerPhoto | null;
};

type Frame = { width: number; height: number };

export const MAX_OUTPUT_SIDE = 2400;
/** The stored crop is what the screen shows. The saved file is rendered again from the original at full size. */
export const SCREEN_SIDE = 1800;
/** How far a measured shape may be from a film size and still be called that size. */
const PROFILE_TOLERANCE = 0.08;

const longOverShort = (size: { width: number; height: number }) => Math.max(size.width, size.height) / Math.min(size.width, size.height);

/** Every film size is judged on the print's shape and its photo window together, so a stretched print isn't read as another size. */
function matchWindow(outer: { profile: PrintProfile; error: number }, ratio: number, innerAspect?: number) {
  if (!innerAspect) return outer;
  const windowRatio = Math.max(innerAspect, 1 / innerAspect);
  const scored = PRINT_PROFILES.map((profile) => {
    const error = Math.abs(ratio - longOverShort(profile)) / longOverShort(profile);
    return { profile, error, total: error + Math.abs(windowRatio - longOverShort(profile.photo)) / longOverShort(profile.photo) };
  });
  return scored.reduce((best, next) => (next.total < best.total ? next : best));
}

/** Output size for a quad, snapped to film geometry when the shape agrees with a profile. */
export function outputSize(quad: Quad, preferredKind?: PrintKind, frame?: Frame, inner?: Quad): { w: number; h: number; kind: PrintKind } {
  const s = quadSides(quad);
  const aspect = quadAspect(quad, frame);
  const long = Math.max((s.top + s.bottom) / 2, (s.left + s.right) / 2);
  let ratio = Math.max(aspect, 1 / aspect);
  const matched = matchWindow(matchProfile(ratio), ratio, inner && quadAspect(inner, frame));
  const preferred = PRINT_PROFILES.find((p) => p.kind === preferredKind);
  const profile = preferred ?? matched.profile;
  const error = preferred ? Math.abs(ratio - longOverShort(preferred)) / longOverShort(preferred) : matched.error;
  let kind: PrintKind = "unknown";
  if (error < PROFILE_TOLERANCE) {
    kind = profile.kind;
    ratio = longOverShort(profile);
  }
  const w = aspect >= 1 ? long : long / ratio;
  const h = aspect >= 1 ? long / ratio : long;
  const k = Math.min(1, SCREEN_SIDE / Math.max(w, h));
  return { w: Math.max(2, Math.round(w * k)), h: Math.max(2, Math.round(h * k)), kind };
}

export function nearestKind(quad: Quad, frame?: Frame, inner?: Quad): Exclude<PrintKind, "unknown"> {
  const aspect = quadAspect(quad, frame);
  const ratio = Math.max(aspect, 1 / aspect);
  return matchWindow(matchProfile(ratio), ratio, inner && quadAspect(inner, frame)).profile.kind;
}

/** Warp a user-confirmed quad into an upright print. Used by auto scan and manual corner edits. */
export function rectifyQuad(source: RGBAImage, quad: Quad, autoRotate = true, preferredKind?: PrintKind) {
  let inferredTurns: number | undefined;
  if (autoRotate && !preferredKind) {
    const aspect = quadAspect(quad, source);
    const thumbnail = warpQuad(source, quad, Math.max(2, Math.round(aspect >= 1 ? 160 : 160 * aspect)), Math.max(2, Math.round(aspect >= 1 ? 160 / aspect : 160)));
    if (thumbnail) {
      const geometry = matchProfile(Math.max(aspect, 1 / aspect));
      const inferred = inferPrintProfile(thumbnail, rotateQuarterTurns, geometry.error <= 0.035 ? geometry.profile.kind : undefined);
      if (inferred.score > 0.25) { preferredKind = inferred.kind; inferredTurns = inferred.turns; }
    }
  }
  const { w, h, kind } = outputSize(quad, preferredKind, source);
  const warped = warpQuad(source, quad, w, h);
  if (!warped) return null;
  let print = warped;
  let inner: InnerPhoto | null;
  if (autoRotate && kind !== "unknown") {
    const turns = inferredTurns ?? profileTurns(print, kind, (i, m) => downscale(i, m).image, rotateQuarterTurns);
    if (turns) print = rotateQuarterTurns(print, turns);
    inner = detectInnerPhoto(print, kind);
  } else {
    inner = detectInnerPhoto(print, kind);
    if (autoRotate && inner) {
      const turns = uprightTurns(inner.rect, print.width, print.height);
      if (turns) {
        print = rotateQuarterTurns(print, turns);
        inner = detectInnerPhoto(print, kind);
      }
    }
  }
  return { print, inner, kind };
}

export function scanPrint(source: RGBAImage, preferredKind?: PrintKind): ScanResult {
  const detection = detectPrint(source);
  if (!detection.quad) return { detection, kind: "unknown", print: null, inner: null };
  const r = rectifyQuad(source, detection.quad, true, preferredKind);
  if (!r) return { detection: { ...detection, status: "none", quad: null, reason: "could not rectify" }, kind: "unknown", print: null, inner: null };
  return { detection, kind: r.kind, print: r.print, inner: r.inner };
}

export function cropToInner(print: RGBAImage, inner: InnerPhoto | null): RGBAImage {
  if (!inner) return print;
  if (inner.quad && inner.bow) return cropWindow(print, inner.quad, inner.bow);
  const r: Rect = inner.rect;
  return cropImage(print, r.x, r.y, r.w, r.h);
}
