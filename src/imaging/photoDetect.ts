import { Quad, orderQuad, polygonArea, quadSides } from "./geometry";
import { CropMode } from "./cropModes";
import { RGBAImage } from "./raster";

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
        const observed = Math.max(width, height) / Math.min(width, height);
        const ratio = mode === "L" ? 127 / 89 : mode === "2L" ? 178 / 127 : observed;
        const score = Math.sqrt(area) * Math.exp(-Math.pow(Math.log(observed / ratio) / .35, 2));
        if (score > bestScore) { bestScore = score; best = quad; }
      } finally { contour.delete(); approx.delete(); }
    }
    return best ? best.map((p) => ({ x: p.x / scale, y: p.y / scale })) as Quad : null;
  } finally { mats.reverse().forEach((mat) => mat.delete()); }
}
