import { decodeInk, INK_HEIGHT, INK_WIDTH, packTensor } from "./chekiModel";
import { runChekiModel } from "./chekiRuntime";
import { resizeCard } from "./chekiVision";
import { frameFeatures, FrameFeatures, InkAt } from "./frameColor";
import { Rect } from "./innerPhoto";
import { RGBAImage } from "./raster";

export type FrameCall = { kind: "white" | "coloured"; confidence: number };
export type FrameJudgement = FrameCall & { isInk?: InkAt };

/** Set between 209 real white cheki (brightness at least 0.70, off-locus at most 19, pattern at most 39) and painted coloured frames. */
const LIMITS = { brightness: 0.45, offLocus: 20, pattern: 40 };
const SCALE = { brightness: 0.25, offLocus: 10, pattern: 15 };
const SURE = 0.7;
const INK_LEVEL = 127;

export function decideFrame({ brightness, offLocus, pattern }: FrameFeatures): FrameCall {
  const margin = Math.min((brightness - LIMITS.brightness) / SCALE.brightness, (LIMITS.offLocus - offLocus) / SCALE.offLocus, (LIMITS.pattern - pattern) / SCALE.pattern);
  return { kind: margin < 0 ? "coloured" : "white", confidence: Math.round((0.5 + 0.5 * Math.min(1, Math.abs(margin))) * 100) / 100 };
}

async function inkMask(print: RGBAImage): Promise<InkAt> {
  const landscape = print.width > print.height;
  const card = resizeCard(print, INK_WIDTH, INK_HEIGHT, landscape);
  const ink = decodeInk(await runChekiModel("ink", packTensor(card.data, 4, INK_WIDTH * INK_HEIGHT), [1, 3, INK_HEIGHT, INK_WIDTH]));
  const at = (value: number, size: number) => Math.max(0, Math.min(size - 1, Math.floor(value * size)));
  return (x, y) => ink[at(landscape ? x : y, INK_HEIGHT) * INK_WIDTH + at(landscape ? 1 - y : x, INK_WIDTH)] > INK_LEVEL;
}

/** Is this cheki frame white? The signature model only runs when pen strokes could change the answer. */
export async function judgeFrame(print: RGBAImage, photo: Rect): Promise<FrameJudgement | null> {
  const features = frameFeatures(print, photo);
  if (!features) return null;
  const first = decideFrame(features);
  if (first.kind === "white" && first.confidence >= SURE) return first;
  const isInk = await inkMask(print);
  const withoutInk = frameFeatures(print, photo, isInk);
  return { ...(withoutInk ? decideFrame(withoutInk) : first), isInk };
}
