import { Quad, quadAspect, quadSides } from "./geometry";
import { PrintKind } from "./profiles";
import { RGBAImage, warpQuad } from "./raster";
import { SCREEN_SIDE } from "./scan";

export type CropMode = "cheki" | "bromide" | "L" | "2L" | "free";
export type CropOptions = { mode?: CropMode; chekiType?: Exclude<PrintKind, "unknown"> | "auto"; photoOnly?: boolean; oriented?: boolean; beauty?: boolean; upscale?: boolean; enhance?: boolean; upright?: boolean; /** Turns by the rules since 0.7. */ carefulTurns?: boolean; /** Turns a cheki by `faceTurns`, since 0.8. */ fourViews?: boolean; /** Leaves people upright who lean their head, since 0.9. */ leaning?: boolean; inner?: Quad | null };

export function photoOutputSize(source: RGBAImage, quad: Quad, mode: CropMode) {
  const sides = quadSides(quad);
  const aspect = quadAspect(quad, source);
  const long = Math.max((sides.top + sides.bottom) / 2, (sides.left + sides.right) / 2);
  const ratio = mode === "L" ? 127 / 89 : mode === "2L" ? 178 / 127 : Math.max(aspect, 1 / aspect);
  const width = aspect >= 1 ? long : long / ratio;
  const height = aspect >= 1 ? long / ratio : long;
  const scale = Math.min(1, SCREEN_SIDE / Math.max(width, height));
  return { w: Math.max(2, Math.round(width * scale)), h: Math.max(2, Math.round(height * scale)) };
}

export function rectifyPhoto(source: RGBAImage, quad: Quad, mode: CropMode) {
  const { w, h } = photoOutputSize(source, quad, mode);
  return warpQuad(source, quad, w, h);
}
