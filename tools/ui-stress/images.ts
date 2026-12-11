import type { Quad } from "../../src/imaging/geometry";
import type { Rect } from "../../src/imaging/innerPhoto";
import type { Size } from "../../src/types";

export type Picture = { original: Blob; thumb: Blob; output: Blob; signature: Blob; size: Size; quad: Quad; others?: Quad[]; photoWindow: Rect };
export type Shape = "mini" | "wide" | "panorama" | "tall" | "transparent" | "mixed";
export type Pictures = Record<Shape, Picture>;

type Draw = (context: CanvasRenderingContext2D) => void;

const SHAPES: Record<Shape, { print: [number, number]; scene: [number, number] }> = {
  mini: { print: [108, 172], scene: [180, 240] },
  wide: { print: [216, 172], scene: [240, 200] },
  panorama: { print: [1600, 80], scene: [1640, 120] },
  tall: { print: [80, 1600], scene: [120, 1640] },
  transparent: { print: [160, 240], scene: [200, 280] },
  mixed: { print: [108, 172], scene: [600, 240] }
};

function render(width: number, height: number, draw: Draw, type = "image/jpeg") {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext("2d")!);
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Fixture image failed")), type, 0.8));
}

const frameEdge = (width: number, height: number) => Math.min(width, height) * 0.08;

const print = (x: number, y: number, width: number, height: number, hue: number): Draw => (context) => {
  const edge = frameEdge(width, height);
  context.fillStyle = "#f4f2ec";
  context.fillRect(x, y, width, height);
  context.fillStyle = `hsl(${hue} 45% 55%)`;
  context.fillRect(x + edge, y + edge, width - edge * 2, height - edge * 4);
  context.fillStyle = `hsl(${hue + 140} 60% 75%)`;
  context.beginPath();
  context.arc(x + width / 2, y + height * 0.4, Math.min(width, height) * 0.2, 0, Math.PI * 2);
  context.fill();
};

const strokes = (width: number, height: number): Draw => (context) => {
  context.strokeStyle = "#d6246e";
  context.lineWidth = Math.max(2, Math.min(width, height) * 0.03);
  context.beginPath();
  context.moveTo(width * 0.15, height * 0.85);
  context.bezierCurveTo(width * 0.35, height * 0.65, width * 0.55, height * 0.98, width * 0.85, height * 0.78);
  context.stroke();
};

async function picture(shape: Shape, hue: number): Promise<Picture> {
  const { print: [width, height], scene: [sceneWidth, sceneHeight] } = SHAPES[shape];
  const x = shape === "mixed" ? 20 : (sceneWidth - width) / 2, y = (sceneHeight - height) / 2;
  const others: Quad[] | undefined = shape === "mixed" ? [
    [{ x: 180, y }, { x: 396, y }, { x: 396, y: y + 172 }, { x: 180, y: y + 172 }],
    [{ x: 430, y }, { x: 574, y }, { x: 574, y: y + 172 }, { x: 430, y: y + 172 }]
  ] : undefined;
  const alpha = shape === "transparent";
  const type = alpha ? "image/png" : "image/jpeg";
  const original = await render(sceneWidth, sceneHeight, (context) => {
    if (alpha) return strokes(sceneWidth, sceneHeight)(context);
    context.fillStyle = "#3b332c";
    context.fillRect(0, 0, sceneWidth, sceneHeight);
    print(x, y, width, height, hue)(context);
    if (others) {
      print(180, y, 216, 172, 190)(context);
      print(430, y, 144, 172, 280)(context);
    }
  }, type);
  const output = await render(width, height, (context) => {
    print(0, 0, width, height, hue)(context);
    strokes(width, height)(context);
  });
  const scale = Math.min(1, 240 / Math.max(width, height));
  const bitmap = await createImageBitmap(alpha ? original : output);
  const thumb = await render(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)), (context) => context.drawImage(bitmap, 0, 0, context.canvas.width, context.canvas.height));
  bitmap.close();
  const signature = await render(width, height, strokes(width, height), "image/png");
  const edge = frameEdge(width, height);
  const photoWindow = { x: edge / width, y: edge / height, w: 1 - edge * 2 / width, h: 1 - edge * 4 / height };
  return { original, thumb, output, signature, photoWindow, others, size: { width: sceneWidth, height: sceneHeight }, quad: [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }] };
}

export async function makePictures(): Promise<Pictures> {
  const entries = await Promise.all((Object.keys(SHAPES) as Shape[]).map(async (shape, index) => [shape, await picture(shape, 20 + index * 67)] as const));
  return Object.fromEntries(entries) as Pictures;
}
