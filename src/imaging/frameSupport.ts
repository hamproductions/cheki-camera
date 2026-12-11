import { Quad } from "./geometry";

type Margins = { left: number; right: number; top: number; bottom: number; innerWmm: number; innerHmm: number };
type Color = [number, number, number];

export function frameSupport(data: ArrayLike<number>, width: number, height: number, quad: Quad, margins: Margins): number {
  const sample = (u: number, v: number): Color | null => {
    const top = { x: quad[0].x + (quad[1].x - quad[0].x) * u, y: quad[0].y + (quad[1].y - quad[0].y) * u };
    const bottom = { x: quad[3].x + (quad[2].x - quad[3].x) * u, y: quad[3].y + (quad[2].y - quad[3].y) * u };
    const x = Math.round(top.x + (bottom.x - top.x) * v), y = Math.round(top.y + (bottom.y - top.y) * v);
    if (x < 0 || y < 0 || x >= width || y >= height) return null;
    const i = (y * width + x) * 4;
    return [data[i], data[i + 1], data[i + 2]];
  };
  const w = margins.left + margins.innerWmm + margins.right, h = margins.top + margins.innerHmm + margins.bottom;
  const edges: Color[][] = [[], [], [], []];
  for (let i = 0; i < 20; i++) {
    const t = .1 + .8 * i / 19;
    const colors = [sample(margins.left / w / 2, t), sample(1 - margins.right / w / 2, t), sample(t, margins.top / h / 2), sample(t, 1 - margins.bottom / h / 2)];
    colors.forEach((color, edge) => { if (color) edges[edge].push(color); });
  }
  const colors = edges.flat();
  if (colors.length < 60) return 0;
  const median = [0, 1, 2].map((channel) => colors.map((color) => color[channel]).sort((a, b) => a - b)[colors.length >> 1]) as Color;
  const max = Math.max(...median), min = Math.min(...median);
  const saturation = max ? (max - min) / max : 1;
  const neutral = Math.max(0, Math.min(1, (.5 - saturation) / .2));
  const distance = (color: Color) => Math.hypot(color[0] - median[0], color[1] - median[1], color[2] - median[2]);
  const tolerance = Math.max(18, max * .18);
  const support = edges.map((edge) => edge.filter((color) => distance(color) < tolerance).length / 20);
  const border = .5 * support.reduce((sum, value) => sum + value, 0) / 4 + .5 * Math.min(...support);
  let different = 0, count = 0;
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const color = sample((margins.left + margins.innerWmm * (.1 + .8 * x / 7)) / w, (margins.top + margins.innerHmm * (.1 + .8 * y / 7)) / h);
    if (color) { count++; if (distance(color) > tolerance * 1.5) different++; }
  }
  return neutral * border * Math.sqrt(different / Math.max(1, count));
}
