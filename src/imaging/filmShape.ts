import { fullImageQuad } from "./chekiModel";
import { PRINT_PROFILES, PrintKind } from "./profiles";
import { RGBAImage, warpQuad } from "./raster";

const MAX_ERROR = 0.16;
const NEGLIGIBLE = 0.002;

/**
 * Resamples a print to its film's exact width:height by shrinking the side that is too long, by exactly the
 * measured error. A shape too far off to be that film is left alone.
 */
export function filmShape(print: RGBAImage, kind: PrintKind): RGBAImage {
  const profile = PRINT_PROFILES.find((entry) => entry.kind === kind);
  if (!profile) return print;
  const upright = profile.width / profile.height;
  const target = (print.width > print.height) === (upright > 1) ? upright : 1 / upright;
  const error = print.width / print.height / target - 1;
  if (Math.abs(error) < NEGLIGIBLE || Math.abs(error) > MAX_ERROR) return print;
  const width = error > 0 ? Math.round(print.height * target) : print.width;
  const height = error > 0 ? print.height : Math.round(print.width / target);
  const fitted = warpQuad(print, fullImageQuad(print), width, height);
  if (!fitted) return print;
  console.info(`[crop] ${kind} shape corrected by ${(error * 100).toFixed(1)}%: ${print.width}x${print.height} -> ${width}x${height}`);
  return fitted;
}
