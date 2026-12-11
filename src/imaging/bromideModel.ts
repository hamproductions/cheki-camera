import { fromHalf, Letterbox, letterbox, MIN_CONFIDENCE, ModelOutput, packTensor, POSE_PAD, POSE_SIZE } from "./chekiModel";
import { runChekiModel } from "./chekiRuntime";
import { resizeCard } from "./chekiVision";
import { isConvexQuad, Quad } from "./geometry";
import { quadOverlap } from "./quadOverlap";
import { RGBAImage } from "./raster";

export type BromideDetection = { quad: Quad; confidence: number };
type Size = { width: number; height: number };

const ROWS = 18;
const BROMIDE_ROW = 4;
const CHEKI_ROW = 5;
const CORNER_ROW = 6;
const NMS_IOU = 0.5;

export function decodeBromides(data: ModelOutput, box: Letterbox, size: Size): BromideDetection[] {
  const anchors = data.length / ROWS;
  const at = (row: number, i: number) => data instanceof Uint16Array ? fromHalf(data[row * anchors + i]) : data[row * anchors + i];
  const candidates: { index: number; confidence: number; bromide: boolean }[] = [];
  for (let index = 0; index < anchors; index++) {
    const bromide = at(BROMIDE_ROW, index), cheki = at(CHEKI_ROW, index);
    const confidence = Math.max(bromide, cheki);
    if (confidence > MIN_CONFIDENCE) candidates.push({ index, confidence, bromide: bromide >= cheki });
  }
  candidates.sort((a, b) => b.confidence - a.confidence);
  const kept: (BromideDetection & { bromide: boolean })[] = [];
  for (const { index, confidence, bromide } of candidates) {
    const quad = Array.from({ length: 4 }, (_, k) => ({
      x: Math.max(0, Math.min(size.width, (at(CORNER_ROW + k * 3, index) - box.left) / box.scale)),
      y: Math.max(0, Math.min(size.height, (at(CORNER_ROW + k * 3 + 1, index) - box.top) / box.scale))
    })) as Quad;
    if (isConvexQuad(quad) && kept.every((other) => quadOverlap(quad, other.quad) < NMS_IOU)) kept.push({ quad, confidence, bromide });
  }
  return kept.filter((detection) => detection.bromide).map(({ quad, confidence }) => ({ quad, confidence }));
}

function padded(source: RGBAImage, box: Letterbox) {
  const content = resizeCard(source, box.width, box.height, false);
  const pixels = new Uint8ClampedArray(POSE_SIZE * POSE_SIZE * 4).fill(POSE_PAD);
  for (let y = 0; y < box.height; y++) {
    pixels.set(content.data.subarray(y * box.width * 4, (y + 1) * box.width * 4), ((box.top + y) * POSE_SIZE + box.left) * 4);
  }
  return pixels;
}

export async function detectBromides(source: RGBAImage): Promise<BromideDetection[]> {
  const box = letterbox(source.width, source.height);
  const tensor = packTensor(padded(source, box), 4, POSE_SIZE * POSE_SIZE);
  return decodeBromides(await runChekiModel("bromide", tensor, [1, 3, POSE_SIZE, POSE_SIZE]), box, source);
}
