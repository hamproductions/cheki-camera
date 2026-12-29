import { fullImageQuad } from "../imaging/chekiModel";
import { OUTPUT_QUALITY } from "../imaging/finishPrint";
import type { Quad } from "../imaging/geometry";
import { turnRect } from "../imaging/innerModel";
import { sampleOrigin } from "../imaging/origin";
import { GainGrid, turnGain } from "../imaging/printEnhance";
import { RGBAImage, rotateQuarterTurns } from "../imaging/raster";
import { AutoCropper, PhotoDetection } from "../imaging/autoCropper";
import { UPSCALE_MAX_SIDE } from "../imaging/upscale";
import { detectLiveFrame } from "../live/detector";
import { Analysis, analysisKey, Format, LiveResult, ProcessInput, ProcessResult, Settings, StageProgress } from "../types";
import { checkpoint } from "./background";
import { takeSkipped } from "./errors";
import { hasF16Gpu } from "./gpu";
import { decodeToRGBA, heldImage, holdBlob, readBitmap, releaseImages, toJpeg, toThumbnail } from "./codec";
import { endTrace, startTrace, timed } from "./progress";

const CHEKI_FRAME_CONFIDENCE = 0.85;
const CROP_STARTS = 0.3;

const storedGain = ({ cols, rows, data }: GainGrid) => ({ cols, rows, data: new Blob([data as Float32Array<ArrayBuffer>]) });

async function analyze(source: RGBAImage, { format, chekiType }: Settings, detection: PhotoDetection): Promise<Analysis> {
  if (format === "free") {
    const { width, height } = source;
    return { quad: null, candidates: [], kind: "unknown", oriented: false, itemType: null, imageSize: { width, height } };
  }
  const result = await AutoCropper.analyze(source, { mode: format, chekiType }, detection);
  if (!result) throw new Error("Couldn't analyze this photo. Try again.");
  return { quad: result.quad, candidates: result.candidates ?? [], selectionCandidates: result.selectionCandidates ?? result.candidates ?? [], kind: result.kind, inner: result.inner ?? null, oriented: !!result.oriented, confidence: result.confidence, itemType: result.itemType?.type ?? null, imageSize: result.imageSize, carefulTurns: true, fourViews: true, leaning: true };
}

const reachesOutside = (quad: Quad, { width, height }: Analysis["imageSize"]) =>
  quad.some(({ x, y }) => x < -1 || y < -1 || x > width + 1 || y > height + 1);

async function crop(uri: string, settings: Settings, analysis: Analysis) {
  const { format, chekiType, enhance, beauty, upscale } = settings;
  const quad = settings.quad ?? (format === "free" ? fullImageQuad(analysis.imageSize) : analysis.quad);
  if (!quad) return null;
  const primary = !settings.quad || JSON.stringify(settings.quad) === JSON.stringify(analysis.quad);
  const options = {
    mode: format,
    inner: primary ? analysis.inner : null,
    chekiType: chekiType === "auto" && primary && analysis.kind !== "unknown" ? analysis.kind : chekiType,
    photoOnly: format === "cheki" && settings.photoOnly,
    oriented: format === "cheki" && analysis.oriented && !settings.quad,
    beauty,
    upscale,
    upright: settings.upright,
    carefulTurns: analysis.carefulTurns,
    fourViews: analysis.fourViews,
    leaning: analysis.leaning
  };
  const variants = await AutoCropper.cropVariants(uri, quad, { ...options, enhance });
  if (!variants) throw new Error("Couldn't crop with these corners. Adjust them and try again.");
  if (options.photoOnly && !variants.photoWindow) throw new Error("Couldn't find the photo edge inside this print. Turn off Photo only to keep the whole print.");
  return { plain: variants.plain, output: variants.enhanced, photoWindow: variants.photoWindow, frame: variants.frame, gain: variants.gain, cropReview: reachesOutside(quad, analysis.imageSize) };
}

/** Looks at the crop afresh: the window seen in the whole photo may be an inner border of a Bromide. */
const hasChekiFrame = async (uri: string, settings: Settings, analysis: Analysis) =>
  analysis.oriented && (analysis.confidence ?? 0) >= CHEKI_FRAME_CONFIDENCE
  && !!(await crop(uri, { ...settings, enhance: false, photoOnly: false, upright: false }, { ...analysis, inner: null }))?.photoWindow;

export async function processPhoto({ id, original, settings, formatChosen, analyses, background, enlarge = background }: ProcessInput, onProgress: (progress: StageProgress) => void): Promise<ProcessResult> {
  startTrace(onProgress);
  takeSkipped();
  try {
    const uri = holdBlob(id, original);
    const found = { ...analyses };
    const detection: PhotoDetection = {};
    const analysisFor = async (next: Settings) => {
      const key = analysisKey(next);
      if (!found[key] || (next.format !== "free" && (!found[key].selectionCandidates || found[key].confidence === undefined))) {
        const source = await decodeToRGBA(uri);
        await checkpoint();
        const analysis = await timed("detect", () => analyze(source, next, detection));
        /** A model that was stopped looks like one that found nothing, so what came out then must not be kept. */
        await checkpoint();
        found[key] = analysis;
      }
      return found[key];
    };
    const automatic = !formatChosen && !settings.quad;
    let applied: Settings = automatic ? { ...settings, format: "cheki" } : settings;
    let analysis = await analysisFor(applied);
    if (automatic && analysis.itemType === "bromide" && !await hasChekiFrame(uri, applied, analysis)) {
      applied = { ...applied, format: "bromide" };
      analysis = { ...await analysisFor(applied), itemType: "bromide" };
      found[analysisKey(applied)] = analysis;
    }
    await checkpoint();
    onProgress({ stage: "crop", fraction: CROP_STARTS, analyses: found });
    const defer = applied.upscale && !enlarge && !await hasF16Gpu().catch(() => false);
    const cropped = await crop(uri, defer ? { ...applied, upscale: false } : applied, analysis);
    if (!cropped) return { format: applied.format, analyses: found, plain: null, output: null, thumb: null, photoWindow: null, frame: null, gain: null, size: null, geometry: null, cropReview: false, skipped: takeSkipped(), timings: endTrace() };
    await checkpoint();
    const encoded = await timed("encode", async () => {
      const rotated = (key: string) => rotateQuarterTurns(heldImage(key), applied.turns);
      const output = rotated(cropped.output);
      const encodedOutput = toJpeg(output, OUTPUT_QUALITY / 100);
      const [outputBlob, plain, thumb] = await Promise.all([
        encodedOutput,
        cropped.plain === cropped.output ? encodedOutput : toJpeg(rotated(cropped.plain), OUTPUT_QUALITY / 100),
        toThumbnail(output)
      ]);
      return { plain, output: outputBlob, thumb, size: { width: output.width, height: output.height }, geometry: sampleOrigin(output) };
    });
    const photoWindow = cropped.photoWindow && turnRect(cropped.photoWindow, applied.turns);
    const { width, height } = heldImage(cropped.output);
    const small = heldImage(cropped.plain), enlarged = small.width * small.height < width * height;
    const upscaleDue = defer && Math.max(width, height) <= UPSCALE_MAX_SIDE;
    return { format: applied.format, analyses: found, ...encoded, photoWindow, frame: cropped.frame, gain: cropped.gain && storedGain(turnGain(cropped.gain, applied.turns)), cropReview: cropped.cropReview, skipped: takeSkipped(), timings: endTrace(), upscaleDue, enlarged };
  } finally {
    endTrace();
    releaseImages();
  }
}

export function detectLive(frame: ImageBitmap, mode?: Format, calm?: boolean): Promise<LiveResult> {
  return detectLiveFrame(readBitmap(frame), mode, calm);
}
