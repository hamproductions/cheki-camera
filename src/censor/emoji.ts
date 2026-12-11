import { createCanvas } from "../effects/canvas";
import type { Mark } from "./types";

const FONT = '"Apple Color Emoji", "Noto Color Emoji", "Segoe UI Emoji", "Twemoji Mozilla", sans-serif';
const SPRITE_SIDE = 256;
const COVER = 1.06;
const PICTOGRAPH = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;

type Sprite = { canvas: HTMLCanvasElement; width: number; height: number };

const sprites = new Map<string, Sprite | null>();

/** The emoji rasterized on this thread and trimmed to its visible pixels, or null when no font draws it. */
function spriteOf(emoji: string) {
  if (sprites.has(emoji)) return sprites.get(emoji)!;
  const scratch = createCanvas(SPRITE_SIDE, SPRITE_SIDE);
  const { context } = scratch;
  context.font = `${SPRITE_SIDE * 0.7}px ${FONT}`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(emoji, SPRITE_SIDE / 2, SPRITE_SIDE / 2);
  const { data } = context.getImageData(0, 0, SPRITE_SIDE, SPRITE_SIDE);
  let left = SPRITE_SIDE, top = SPRITE_SIDE, right = -1, bottom = -1;
  for (let y = 0; y < SPRITE_SIDE; y++) {
    for (let x = 0; x < SPRITE_SIDE; x++) {
      if (data[(y * SPRITE_SIDE + x) * 4 + 3] < 24) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  let sprite: Sprite | null = null;
  if (right >= left) {
    const width = right - left + 1, height = bottom - top + 1;
    const trimmed = createCanvas(width, height);
    trimmed.context.drawImage(scratch.canvas, left, top, width, height, 0, 0, width, height);
    sprite = { canvas: trimmed.canvas, width, height };
  }
  sprites.set(emoji, sprite);
  return sprite;
}

export function firstEmoji(text: string) {
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)) {
    if (PICTOGRAPH.test(segment)) return segment;
  }
  return null;
}

/** Draws the emoji over each mark so that its visible shape spans the mark's full circle. */
export function drawMarks(context: CanvasRenderingContext2D, emoji: string, marks: Mark[], width: number, height: number) {
  const sprite = spriteOf(emoji);
  if (!sprite) return;
  const long = Math.max(width, height);
  context.imageSmoothingQuality = "high";
  for (const mark of marks) {
    const scale = (mark.r * long * 2 * COVER) / Math.max(sprite.width, sprite.height);
    const w = sprite.width * scale, h = sprite.height * scale;
    context.save();
    context.translate(mark.x * width, mark.y * height);
    context.rotate(mark.a ?? 0);
    context.drawImage(sprite.canvas, -w / 2, -h / 2, w, h);
    context.restore();
  }
}
