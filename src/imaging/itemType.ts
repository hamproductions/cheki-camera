import { fromHalf, packTensor } from "./chekiModel";
import { runChekiModel } from "./chekiRuntime";
import { warpCard } from "./chekiVision";
import { Quad, quadSides } from "./geometry";
import { RGBAImage } from "./raster";
import { ModelError, skipStep } from "../engine/errors";

export const ITEM_TYPE_CLASSES = ["cheki_pin", "cheki_2shot", "bromide"] as const;
export type DetectedItemType = { type: (typeof ITEM_TYPE_CLASSES)[number]; confidence: number };

const SIZE = 224;
const FILL = 114;

function boxDown(image: RGBAImage, k: number): RGBAImage {
  if (k === 1) return image;
  const width = Math.floor(image.width / k), height = Math.floor(image.height / k), data = new Uint8ClampedArray(width * height * 4), src = image.data, area = k * k;
  const sum = new Uint32Array(width * 4);
  for (let y = 0; y < height; y++) {
    sum.fill(0);
    for (let dy = 0; dy < k; dy++) {
      const row = (y * k + dy) * image.width * 4;
      for (let x = 0; x < width; x++) {
        for (let dx = 0; dx < k; dx++) {
          const i = row + (x * k + dx) * 4;
          sum[x * 4] += src[i]; sum[x * 4 + 1] += src[i + 1]; sum[x * 4 + 2] += src[i + 2]; sum[x * 4 + 3] += src[i + 3];
        }
      }
    }
    for (let i = 0; i < width * 4; i++) data[y * width * 4 + i] = Math.round(sum[i] / area);
  }
  return { width, height, data };
}

function letterboxPrint(source: RGBAImage, quad: Quad): RGBAImage {
  const sides = quadSides(quad), w = (sides.top + sides.bottom) / 2, h = (sides.left + sides.right) / 2;
  const scale = SIZE / Math.max(w, h);
  const width = Math.max(1, Math.round(w * scale)), height = Math.max(1, Math.round(h * scale));
  const k = Math.min(8, Math.max(1, Math.round(1 / scale)));
  const print = boxDown(warpCard(source, quad, width * k, height * k), k);
  const data = new Uint8ClampedArray(SIZE * SIZE * 4).fill(FILL);
  const left = (SIZE - print.width) >> 1, top = (SIZE - print.height) >> 1;
  for (let y = 0; y < print.height; y++) data.set(print.data.subarray(y * print.width * 4, (y + 1) * print.width * 4), ((top + y) * SIZE + left) * 4);
  return { width: SIZE, height: SIZE, data };
}

/** With `cheki`, the print is already known to be one and the model only chooses between pin and two-shot. */
export async function classifyItemType(source: RGBAImage, quad: Quad | null, cheki = false): Promise<DetectedItemType | null> {
  try {
    const region: Quad = quad ?? [{ x: 0, y: 0 }, { x: source.width, y: 0 }, { x: source.width, y: source.height }, { x: 0, y: source.height }];
    const output = await runChekiModel("type", packTensor(letterboxPrint(source, region).data, 4, SIZE * SIZE), [1, 3, SIZE, SIZE]);
    const values = Array.from(output, (value) => output instanceof Uint16Array ? fromHalf(value) : value);
    const max = Math.max(...values), exp = values.map((value, i) => cheki && ITEM_TYPE_CLASSES[i] === "bromide" ? 0 : Math.exp(value - max)), total = exp.reduce((a, b) => a + b, 0);
    const best = exp.indexOf(Math.max(...exp));
    return { type: ITEM_TYPE_CLASSES[best], confidence: exp[best] / total };
  } catch (e) {
    if (e instanceof ModelError) skipStep("type", e);
    else console.warn("Item type classification failed", e);
    return null;
  }
}
