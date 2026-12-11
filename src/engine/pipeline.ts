import { fullImageQuad } from "../imaging/chekiModel";
import { OUTPUT_QUALITY } from "../imaging/finishPrint";
import { turnRect } from "../imaging/innerModel";
import { rotateQuarterTurns } from "../imaging/raster";
import { AutoCropper } from "../imaging/autoCropper";
import { detectLiveFrame } from "../live/detector";
import { Analysis, analysisKey, LiveResult, ProcessInput, ProcessResult, Settings, StageProgress } from "../types";
import { decodeToRGBA, heldImage, holdBlob, readBitmap, releaseImages, toJpeg, toThumbnail } from "./codec";
import { endTrace, startTrace, timed } from "./progress";

async function analyze(uri: string, { format, chekiType }: Settings): Promise<Analysis> {
  if (format === "free") {
    const { width, height } = await decodeToRGBA(uri);
    return { quad: null, candidates: [], kind: "unknown", oriented: false, itemType: null, imageSize: { width, height } };
  }
  await decodeToRGBA(uri);
  const result = await AutoCropper.analyze(uri, { mode: format, chekiType });
  if (!result) throw new Error("Couldn't analyse this photo.");
  return { quad: result.quad, candidates: result.candidates ?? [], selectionCandidates: result.selectionCandidates ?? result.candidates ?? [], kind: result.kind, oriented: !!result.oriented, itemType: result.itemType?.type ?? null, imageSize: result.imageSize };
}

async function crop(uri: string, settings: Settings, analysis: Analysis) {
  const { format, chekiType, enhance, beauty, upscale } = settings;
  const quad = settings.quad ?? (format === "free" ? fullImageQuad(analysis.imageSize) : analysis.quad);
  if (!quad) return null;
  const primary = !settings.quad || JSON.stringify(settings.quad) === JSON.stringify(analysis.quad);
  const options = {
    mode: format,
    chekiType: chekiType === "auto" && primary && analysis.kind !== "unknown" ? analysis.kind : chekiType,
    photoOnly: format === "cheki" && settings.photoOnly,
    oriented: format === "cheki" && analysis.oriented && !settings.quad,
    beauty,
    upscale
  };
  const variants = await AutoCropper.cropVariants(uri, quad, { ...options, enhance });
  if (!variants) throw new Error("Couldn't crop with these corners. Adjust them and try again.");
  if (options.photoOnly && !variants.photoWindow) throw new Error("Couldn't find the photo edge inside this print. Turn off Photo only to keep the whole print.");
  return { plain: variants.plain, output: variants.enhanced, photoWindow: variants.photoWindow };
}

export async function processPhoto({ id, original, settings, formatChosen, analyses }: ProcessInput, onProgress: (progress: StageProgress) => void): Promise<ProcessResult> {
  startTrace(onProgress);
  try {
    const uri = holdBlob(id, original);
    const found = { ...analyses };
    const analysisFor = async (next: Settings) => {
      const key = analysisKey(next);
      if (!found[key] || (next.format !== "free" && !found[key].selectionCandidates)) {
        await decodeToRGBA(uri);
        found[key] = await timed("detect", () => analyze(uri, next));
      }
      return found[key];
    };
    let applied = settings;
    let analysis = await analysisFor(applied);
    if (!formatChosen && applied.format === "cheki" && !applied.quad && analysis.itemType === "bromide") {
      applied = { ...applied, format: "bromide" };
      analysis = { ...await analysisFor(applied), itemType: "bromide" };
      found[analysisKey(applied)] = analysis;
    }
    const cropped = await crop(uri, applied, analysis);
    if (!cropped) return { format: applied.format, analyses: found, plain: null, output: null, thumb: null, photoWindow: null, timings: endTrace() };
    const encoded = await timed("encode", async () => {
      const rotated = (key: string) => rotateQuarterTurns(heldImage(key), applied.turns);
      const output = rotated(cropped.output);
      const encodedOutput = toJpeg(output, OUTPUT_QUALITY / 100);
      const [outputBlob, plain, thumb] = await Promise.all([
        encodedOutput,
        cropped.plain === cropped.output ? encodedOutput : toJpeg(rotated(cropped.plain), OUTPUT_QUALITY / 100),
        toThumbnail(output)
      ]);
      return { plain, output: outputBlob, thumb };
    });
    const photoWindow = cropped.photoWindow && turnRect(cropped.photoWindow, applied.turns);
    return { format: applied.format, analyses: found, ...encoded, photoWindow, timings: endTrace() };
  } finally {
    endTrace();
    releaseImages();
  }
}

export function detectLive(frame: ImageBitmap): Promise<LiveResult> {
  return detectLiveFrame(readBitmap(frame));
}
