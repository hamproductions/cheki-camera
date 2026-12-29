import { ChekiDetectionResult, decodePose, letterbox, packTensor, POSE_PAD, POSE_SIZE } from "./chekiModel";
import { runChekiModel } from "./chekiRuntime";
import { Quad } from "./geometry";
import { derive } from "./origin";
import { RGBAImage, warpQuad } from "./raster";

function canvasContext(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Couldn't show the photo. Close other tabs, then try again.");
  return context;
}

function sourceContext(source: RGBAImage) {
  const context = canvasContext(source.width, source.height);
  context.putImageData(new ImageData(source.data as Uint8ClampedArray<ArrayBuffer>, source.width, source.height), 0, 0);
  return context;
}

export async function detectChekiQuads(source: RGBAImage): Promise<ChekiDetectionResult[]> {
  const box = letterbox(source.width, source.height);
  const original = sourceContext(source);
  const padded = canvasContext(POSE_SIZE, POSE_SIZE);
  padded.fillStyle = `rgb(${POSE_PAD},${POSE_PAD},${POSE_PAD})`;
  padded.fillRect(0, 0, POSE_SIZE, POSE_SIZE);
  padded.imageSmoothingQuality = "high";
  padded.drawImage(original.canvas, box.left, box.top, box.width, box.height);
  const tensor = packTensor(padded.getImageData(0, 0, POSE_SIZE, POSE_SIZE).data, 4, POSE_SIZE * POSE_SIZE);
  return decodePose(await runChekiModel("pose", tensor, [1, 3, POSE_SIZE, POSE_SIZE]), box);
}

export function warpCard(source: RGBAImage, quad: Quad, width: number, height: number): RGBAImage {
  const card = warpQuad(source, quad, width, height);
  if (!card) throw new Error("These corners don't outline a print. Adjust them and try again.");
  return card;
}

export function resizeCard(source: RGBAImage, width: number, height: number, landscape: boolean, quality: ImageSmoothingQuality = "high"): RGBAImage {
  const context = canvasContext(width, height);
  context.imageSmoothingQuality = quality;
  if (landscape) {
    context.translate(width, 0);
    context.rotate(Math.PI / 2);
    context.drawImage(sourceContext(source).canvas, 0, 0, height, width);
  } else {
    context.drawImage(sourceContext(source).canvas, 0, 0, width, height);
  }
  context.setTransform(1, 0, 0, 1, 0, 0);
  const resized = { width, height, data: context.getImageData(0, 0, width, height).data };
  return derive(source, resized, (u, v) => landscape ? { x: v, y: 1 - u } : { x: u, y: v });
}
