import { resizeCard } from "./chekiVision";
import { FrameJudgement } from "./frameDecision";
import { InnerPhoto, Rect } from "./innerPhoto";
import { frameGainGrid } from "./printEnhance";
import { enhancePrint } from "./printFilters";
import { RGBAImage } from "./raster";
import { cropToInner, MAX_OUTPUT_SIDE } from "./scan";
import { skinMask } from "./skinMask";
import { upscaleImage } from "./upscale";
import { timed, timedSync } from "../engine/progress";
import { rethrowModelError, skipStep } from "../engine/errors";

export const OUTPUT_QUALITY = 95;

export type FinishOptions = { photoOnly?: boolean; enhance?: boolean; beauty?: boolean; upscale?: boolean; findFaces?: (print: RGBAImage) => Promise<Rect[]>; frame?: FrameJudgement | null };

async function upscaled(print: RGBAImage, inner: InnerPhoto | null) {
  const large = await upscaleImage(print);
  if (large === print) return { print, inner };
  const fit = Math.min(1, MAX_OUTPUT_SIDE / Math.max(large.width, large.height));
  const out = fit < 1 ? resizeCard(large, Math.round(large.width * fit), Math.round(large.height * fit), false) : large;
  const k = out.width / print.width;
  return { print: out, inner: inner && scaled(inner, k) };
}

const scaled = ({ rect, quad, bow, source }: InnerPhoto, k: number): InnerPhoto => ({
  source,
  rect: { x: rect.x * k, y: rect.y * k, w: rect.w * k, h: rect.h * k },
  quad: quad?.map((p) => ({ x: p.x * k, y: p.y * k })) as InnerPhoto["quad"],
  bow: bow?.map((value) => value * k)
});

export async function finishPrint(source: RGBAImage, sourceInner: InnerPhoto | null, opts: FinishOptions = {}): Promise<RGBAImage> {
  if (opts.enhance === false) return opts.photoOnly ? cropToInner(source, sourceInner) : source;
  const unscaled = { print: source, inner: sourceInner };
  const { print, inner } = opts.upscale ? await timed("upscale", () => upscaled(source, sourceInner)).catch((error) => { skipStep("upscale", error); return unscaled; }) : unscaled;
  const { findFaces } = opts;
  const faces = opts.beauty && findFaces ? await timed("beauty", () => findFaces(print)).catch((error) => { rethrowModelError(error); return []; }) : [];
  const skin = faces.length ? timedSync("beauty", () => skinMask(print, faces)) : null;
  const { frame } = opts;
  const white = frame?.kind === "coloured" ? null : inner?.rect ?? null;
  const enhanced = await enhancePrint(print, () => frameGainGrid(print, white, frame?.isInk), skin);
  return opts.photoOnly ? cropToInner(enhanced, inner) : enhanced;
}
