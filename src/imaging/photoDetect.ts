import { Quad, orderQuad, polygonArea, quadSides } from "./geometry";
import { fullImageQuad } from "./chekiModel";
import { CropMode } from "./cropModes";
import { RGBAImage } from "./raster";

/** Smaller than this, a four-sided shape is a detail inside a print (a label, a logo), not the print. */
const MIN_AREA = 0.05;
const MIN_SIDE = 0.1;
const PRINT_SHAPE = { min: 1.15, max: 1.65 };
/** Detail reaches this far across a print that fills its image; on the owner's data a print lying in a scene stays under 0.66. */
const FILLS_FRAME = 0.75;
const DETAIL = { side: 400, contrast: 18, share: 0.03 };

/** The smaller of the shares of width and height spanned by rows and columns that have detail in them. Measured on a small, smoothed copy so that grain doesn't count. */
function detailExtent(cv: any, gray: any) {
  const scale = Math.min(1, DETAIL.side / Math.max(gray.cols, gray.rows));
  const small = new cv.Mat();
  try {
    cv.resize(gray, small, new cv.Size(Math.round(gray.cols * scale), Math.round(gray.rows * scale)), 0, 0, cv.INTER_AREA);
    cv.GaussianBlur(small, small, new cv.Size(5, 5), 1);
    const width = small.cols, height = small.rows, data: Uint8Array = small.data;
    const rows = new Float32Array(height), columns = new Float32Array(width);
    for (let y = 0; y + 1 < height; y++) {
      for (let x = 0; x + 1 < width; x++) {
        const at = y * width + x;
        if (Math.abs(data[at + 1] - data[at]) + Math.abs(data[at + width] - data[at]) <= DETAIL.contrast) continue;
        rows[y]++;
        columns[x]++;
      }
    }
    const span = (counts: Float32Array, across: number) => {
      const busy = [...counts.keys()].filter((i) => counts[i] > DETAIL.share * across);
      return busy.length ? (busy[busy.length - 1] - busy[0]) / counts.length : 0;
    };
    return Math.min(span(rows, width), span(columns, height));
  } finally {
    small.delete();
  }
}

export function detectPhotoQuad(cv: any, source: RGBAImage, mode: CropMode): Quad | null {
  const scale = Math.min(1, 800 / Math.max(source.width, source.height));
  const full = document.createElement("canvas");
  full.width = source.width; full.height = source.height;
  full.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(source.data), source.width, source.height), 0, 0);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(source.width * scale); canvas.height = Math.round(source.height * scale);
  canvas.getContext("2d")!.drawImage(full, 0, 0, canvas.width, canvas.height);
  const mats: any[] = [];
  const keep = (mat: any) => { mats.push(mat); return mat; };
  try {
    const src = keep(cv.imread(canvas)), gray = keep(new cv.Mat()), edges = keep(new cv.Mat());
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
    cv.Canny(gray, edges, 30, 90);
    const contours = keep(new cv.MatVector()), hierarchy = keep(new cv.Mat());
    cv.findContours(edges, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
    let best: Quad | null = null, bestScore = 0;
    for (let i = 0; i < contours.size(); i++) {
      const contour = contours.get(i), approx = new cv.Mat();
      try {
        cv.approxPolyDP(contour, approx, .02 * cv.arcLength(contour, true), true);
        if (approx.rows !== 4 || !cv.isContourConvex(approx)) continue;
        const points = approx.data32S;
        const quad = orderQuad([0, 1, 2, 3].map((j) => ({ x: points[j * 2], y: points[j * 2 + 1] })));
        const area = polygonArea(quad) / (canvas.width * canvas.height);
        if (area < .005 || area > .95) continue;
        const sides = quadSides(quad), width = (sides.top + sides.bottom) / 2, height = (sides.left + sides.right) / 2;
        if (area < MIN_AREA || Math.min(width, height) < MIN_SIDE * Math.min(canvas.width, canvas.height)) continue;
        const observed = Math.max(width, height) / Math.min(width, height);
        const ratio = mode === "L" ? 127 / 89 : mode === "2L" ? 178 / 127 : observed;
        const score = Math.sqrt(area) * Math.exp(-Math.pow(Math.log(observed / ratio) / .35, 2));
        if (score > bestScore) { bestScore = score; best = quad; }
      } finally { contour.delete(); approx.delete(); }
    }
    if (best) return best.map((p) => ({ x: p.x / scale, y: p.y / scale })) as Quad;
    const shape = Math.max(source.width, source.height) / Math.min(source.width, source.height);
    return shape >= PRINT_SHAPE.min && shape <= PRINT_SHAPE.max && detailExtent(cv, gray) >= FILLS_FRAME ? fullImageQuad(source) : null;
  } finally { mats.reverse().forEach((mat) => mat.delete()); }
}
