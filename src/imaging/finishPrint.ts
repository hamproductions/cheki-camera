import { enlargePrint } from "./enlarge";
import { InnerPhoto, Rect, scaleInner } from "./innerPhoto";
import { sameFrame } from "./origin";
import { GainGrid } from "./printEnhance";
import { enhancePrint } from "./printFilters";
import { RGBAImage } from "./raster";
import { cropToInner } from "./scan";
import { skinMask } from "./skinMask";
import { timed, timedSync } from "../engine/progress";
import { ModelError, rethrowModelError, skipStep } from "../engine/errors";

export const OUTPUT_QUALITY = 95;

export type FinishOptions = { photoOnly?: boolean; enhance?: boolean; beauty?: boolean; upscale?: boolean; findFaces?: (print: RGBAImage) => Promise<Rect[]>; gain?: GainGrid | null };

async function upscaled(print: RGBAImage, inner: InnerPhoto | null) {
  const large = await enlargePrint(print).catch((error) => {
    if (!(error instanceof ModelError)) throw error;
    return enlargePrint(print, true);
  });
  if (large === print) return { print, inner };
  const k = large.width / print.width;
  return { print: sameFrame(print, large), inner: inner && scaleInner(inner, k, k) };
}

export async function finishPrint(source: RGBAImage, sourceInner: InnerPhoto | null, opts: FinishOptions = {}): Promise<RGBAImage> {
  if (opts.enhance === false) return opts.photoOnly ? cropToInner(source, sourceInner) : source;
  const unscaled = { print: source, inner: sourceInner };
  const { print, inner } = opts.upscale ? await timed("upscale", () => upscaled(source, sourceInner)).catch((error) => { skipStep("upscale", error); return unscaled; }) : unscaled;
  const { findFaces } = opts;
  const faces = opts.beauty && findFaces ? await timed("beauty", () => findFaces(print)).catch((error) => { rethrowModelError(error); return []; }) : [];
  const skin = faces.length ? timedSync("beauty", () => skinMask(print, faces)) : null;
  const enhanced = sameFrame(print, await enhancePrint(print, opts.gain ?? null, skin, print !== source));
  return opts.photoOnly ? cropToInner(enhanced, inner) : enhanced;
}
