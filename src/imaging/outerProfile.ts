import { dist } from "./geometry";
import { RGBAImage } from "./raster";

export type BoundarySide = { a: { x: number; y: number }; b: { x: number; y: number }; nx: number; ny: number };
export type ProfileSampler = (side: BoundarySide, along: number, band: number) => number[][];

function colorAt({ width, height, data }: RGBAImage, x: number, y: number, out: number[]) {
  if (x < 0 || y < 0 || x > width - 1 || y > height - 1) return false;
  const x0 = Math.min(width - 2, x | 0), y0 = Math.min(height - 2, y | 0), fx = x - x0, fy = y - y0;
  const i = (y0 * width + x0) * 4, j = i + width * 4;
  for (let c = 0; c < 3; c++) out[c] += (data[i + c] * (1 - fx) + data[i + 4 + c] * fx) * (1 - fy) + (data[j + c] * (1 - fx) + data[j + 4 + c] * fx) * fy;
  return true;
}

export function openOuterProfiles(image: RGBAImage): { sample: ProfileSampler; close(): void } {
  return {
    sample: ({ a, b, nx, ny }, s, band) => {
      const length = dist(a, b), dx = (b.x - a.x) / length, dy = (b.y - a.y) / length;
      const px = a.x + (b.x - a.x) * s - 0.5, py = a.y + (b.y - a.y) * s - 0.5;
      const reach = Math.ceil(band) + 2 + 1;
      const colors: number[][] = [];
      for (let t = -reach; t <= reach; t++) {
        const sum = [0, 0, 0];
        let count = 0;
        for (let along = -1; along <= 1; along++) if (colorAt(image, px + dx * along * 1.5 + nx * t, py + dy * along * 1.5 + ny * t, sum)) count++;
        colors.push(count ? sum.map((v) => v / count) : [NaN, NaN, NaN]);
      }
      return colors;
    },
    close: () => undefined
  };
}
