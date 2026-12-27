import { convexHull, isConvexQuad, orderQuad, Point, polygonArea, Quad, reduceToQuad } from "./geometry";
import { toLab } from "./photoNeutral";
import { downscale, RGBAImage } from "./raster";

const SIDE = 480;
/** The rim of the picture that has to be table, and how much of it must look like one pale sheet. */
const RIM = { share: 0.06, light: 55, chroma: 26, same: 7, needed: 0.6 };
/** Colour distance from the sheet that is not paper any more, a stroke's width that is ink and not photo, and the smallest photo. */
const PHOTO = { distance: 9, stroke: 3, area: 0.03, filled: 0.86 };

const median = (values: number[]) => values.slice().sort((a, b) => a - b)[values.length >> 1];

/** Brightness of the sheet as a plane, since light falls off across a table. */
function planeThrough(points: number[][]) {
  const m = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
  for (const [x, y, value] of points) {
    const basis = [1, x, y, value];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) m[r][c] += basis[r] * basis[c];
  }
  for (let c = 0; c < 3; c++) {
    if (Math.abs(m[c][c]) < 1e-9) return null;
    for (let r = 0; r < 3; r++) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let k = c; k < 4; k++) m[r][k] -= f * m[c][k];
    }
  }
  const [base, dx, dy] = m.map((row, i) => row[3] / row[i]);
  return (x: number, y: number) => base + dx * x + dy * y;
}

/** Keeps a pixel when all (`every`) or any of its neighbours up to `radius` away are set. */
function spread(mask: Uint8Array, width: number, height: number, radius: number, every: boolean) {
  const pass = (from: Uint8Array, vertical: boolean) => {
    const out = new Uint8Array(from.length);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let sum = 0, count = 0;
        for (let d = -radius; d <= radius; d++) {
          const px = vertical ? x : x + d, py = vertical ? y + d : y;
          if (px < 0 || py < 0 || px >= width || py >= height) continue;
          sum += from[py * width + px];
          count++;
        }
        out[y * width + x] = every ? Number(sum === count) : Number(sum > 0);
      }
    }
    return out;
  };
  return pass(pass(mask, false), true);
}

function regions(mask: Uint8Array, width: number, height: number) {
  const seen = new Uint8Array(mask.length), found: Point[][] = [], stack: number[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const points: Point[] = [];
    let area = 0;
    seen[start] = 1;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop()!, x = i % width, y = (i - x) / width;
      area++;
      let rim = false;
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) { rim = true; continue; }
        const next = ny * width + nx;
        if (!mask[next]) rim = true;
        else if (!seen[next]) { seen[next] = 1; stack.push(next); }
      }
      if (rim) points.push({ x, y }, { x: x + 1, y }, { x, y: y + 1 }, { x: x + 1, y: y + 1 });
    }
    if (area >= PHOTO.area * mask.length) found.push(points);
  }
  return found;
}

/** Rectangles that stand out from one large pale sheet: the photos of white prints on a white table. Empty on any other background. */
export function photosOnPaper(source: RGBAImage): Quad[] {
  const { image: { width, height, data }, scale } = downscale(source, SIDE);
  const labs = Array.from({ length: width * height }, (_, i) => toLab(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]));
  const rim = Math.round(RIM.share * Math.max(width, height)), edge: number[][] = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (x < rim || y < rim || x >= width - rim || y >= height - rim) edge.push([x, y, ...labs[y * width + x]]);
  const pale = edge.filter(([, , l, a, b]) => l >= RIM.light && Math.hypot(a, b) <= RIM.chroma);
  if (pale.length < edge.length * RIM.needed) return [];
  let light = planeThrough(pale), tone = [median(pale.map((p) => p[3])), median(pale.map((p) => p[4]))];
  for (let round = 0; round < 3 && light; round++) {
    const sheet: number[][] = [];
    for (let y = 0; y < height; y += 2) {
      for (let x = 0; x < width; x += 2) {
        const [l, a, b] = labs[y * width + x];
        if (Math.hypot(l - light(x, y), a - tone[0], b - tone[1]) < RIM.same) sheet.push([x, y, l, a, b]);
      }
    }
    if (sheet.length < 50) return [];
    light = planeThrough(sheet);
    tone = [median(sheet.map((p) => p[3])), median(sheet.map((p) => p[4]))];
  }
  if (!light) return [];
  const mask = Uint8Array.from(labs, ([l, a, b], i) => Number(Math.hypot(l - light!(i % width, Math.floor(i / width)), a - tone[0], b - tone[1]) > PHOTO.distance));
  const photo = spread(spread(mask, width, height, PHOTO.stroke, true), width, height, PHOTO.stroke, false);
  const solid = spread(spread(photo, width, height, 3, false), width, height, 3, true);
  return regions(solid, width, height).flatMap((points) => {
    const hull = convexHull(points), four = reduceToQuad(hull);
    if (!four || four.length !== 4) return [];
    const quad = orderQuad(four);
    return isConvexQuad(quad) && polygonArea(hull) >= PHOTO.filled * polygonArea(quad) ? [quad.map(({ x, y }) => ({ x: x / scale, y: y / scale })) as Quad] : [];
  });
}
