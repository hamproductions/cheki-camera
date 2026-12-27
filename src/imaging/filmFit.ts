import { warpCard } from "./chekiVision";
import { applyHomography, homography, isConvexQuad, lineIntersection, Point, Quad, quadAspect } from "./geometry";
import { TOP_MARGIN_MM } from "./innerPhoto";
import { snapQuad } from "./outerSnap";
import { toLab } from "./photoNeutral";
import { PRINT_PROFILES, PrintProfile } from "./profiles";
import { RGBAImage } from "./raster";

/** Millimetres of table kept around the frame, and pixels per millimetre of the flattened print. */
const ROOM = 5, SCALE = 10;
/** Relative difference between the window's shape and the film's. Square, mini and wide lie far apart. */
const SHAPE = 0.045;
/** Window corners may be this far off (share of the print) before they are laid onto the visible photo edge. */
const WINDOW_BANDS = [0.03, 0.0125];
/** How far the paper's edge is looked for around the place the film's measurements give, and how much a side may tilt (mm). */
const REACH = 2.2, TILT = 1.2, TILT_STEP = 0.15, STRETCHES = 40;
/** Half of the edge kernel and its gap in pixels, and the ends of a side that are left out. */
const KERNEL = 4, GAP = 1, CORNER = 0.06;
/** An edge counts when it stands out this much from the other places nearby, and from sensor noise in levels. */
const CLEAR = 5, LEAST = 0.5;
/** Pull towards the expected place, in mm. */
const NEAR = 1;
/** Further than this from its place (mm) an edge belongs to something else. */
const PLACE = 1.5;
/** How far (mm) a side the corner model saw may lie from its place to fill in for an edge that can't be seen. */
const PRIOR = 3;
/** Pixels this far from the paper are ink and say nothing about its edge. */
const INK = 40;
/** A thin border ends this far (mm) below the photo, where instax still has paper. */
const THIN = { from: 3.2, to: 12, step: 1.6, reach: 1 };
/** Paper: at least this light, and at most this colourful. */
const PAPER = { light: 45, chroma: 30, bands: 3 };

export type FilmFit = { quad: Quad; window: Quad; kind: PrintProfile["kind"]; /** Sides whose faint edge was really seen, and whether the one below the thick margin is among them. */ seen: number; bottom: boolean; strength: number };

type Line = { at: number; tilt: number; strength: number };

/**
 * The faint straight edge near `at` across a flattened picture. White paper on a white table differs by a level or two,
 * far below the noise of one pixel, so the difference is averaged along the whole side before it is judged.
 */
function faintEdge({ width, height, data }: RGBAImage, paper: number[], vertical: boolean, at: number, from: number, to: number): Line | null {
  const reach = Math.round(REACH * SCALE), pad = KERNEL + GAP + Math.ceil(TILT * SCALE / 2), span = reach + pad, size = span * 2 + 1;
  const first = Math.round(from + (to - from) * CORNER), last = Math.round(to - (to - from) * CORNER), rows = last - first;
  const across = vertical ? width : height, centre = Math.round(at);
  if (centre - span < 0 || centre + span >= across || rows < 20) return null;
  /** Sums per stretch of the side, so that every tilt only has to shift and add the stretches. */
  const margin = Math.ceil(TILT * SCALE / 2) + 1, wide = size + margin * 2;
  const stretches = Array.from({ length: STRETCHES }, (_, part) => {
    const sums = new Float64Array(wide * 3), count = new Float64Array(wide);
    for (let i = Math.floor(rows * part / STRETCHES); i < Math.floor(rows * (part + 1) / STRETCHES); i++) {
      for (let t = 0; t < wide; t++) {
        const place = centre - span - margin + t;
        if (place < 0 || place >= across) continue;
        const o = (vertical ? (first + i) * width + place : place * width + first + i) * 4;
        if (Math.abs(data[o] - paper[0]) + Math.abs(data[o + 1] - paper[1]) + Math.abs(data[o + 2] - paper[2]) > INK * 3) continue;
        for (let c = 0; c < 3; c++) sums[t * 3 + c] += data[o + c];
        count[t]++;
      }
    }
    return { sums, count };
  });
  const profile = (tilt: number) => {
    const sums = new Float64Array(size * 3), count = new Float64Array(size);
    stretches.forEach((stretch, part) => {
      const shift = margin + Math.round(tilt * SCALE * ((part + 0.5) / STRETCHES - 0.5));
      for (let t = 0; t < size; t++) {
        for (let c = 0; c < 3; c++) sums[t * 3 + c] += stretch.sums[(t + shift) * 3 + c];
        count[t] += stretch.count[t + shift];
      }
    });
    return sums.map((sum, i) => sum / Math.max(1, count[Math.floor(i / 3)]));
  };
  let best: Line | null = null, bestRank = 0;
  for (let tilt = -TILT; tilt <= TILT + 1e-6; tilt += TILT_STEP) {
    const mean = profile(tilt), steps: number[] = [];
    for (let t = pad; t < size - pad; t++) {
      let total = 0;
      for (let c = 0; c < 3; c++) {
        let change = 0;
        for (let k = GAP; k < GAP + KERNEL; k++) change += mean[(t + k) * 3 + c] - mean[(t - k) * 3 + c];
        total += (change / KERNEL) ** 2;
      }
      steps.push(Math.sqrt(total));
    }
    const sorted = steps.slice().sort((a, b) => a - b), middle = sorted[sorted.length >> 1];
    const spread = Math.max(0.08, sorted.map((step) => Math.abs(step - middle)).sort((a, b) => a - b)[sorted.length >> 1]);
    for (let i = 1; i < steps.length - 1; i++) {
      if (steps[i] < steps[i - 1] || steps[i] <= steps[i + 1] || steps[i] - middle < Math.max(LEAST, CLEAR * spread)) continue;
      const offset = i + pad - span, rank = (steps[i] - middle) * Math.exp(-((offset / SCALE / NEAR) ** 2) / 2);
      if (rank <= bestRank) continue;
      bestRank = rank;
      best = { at: centre + offset + 0.5, tilt, strength: (steps[i] - middle) / spread };
    }
  }
  return best;
}

const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1];

/** The colour of the paper between window and edge, or null when too few of the four margins look like one pale sheet. */
function paperOf({ width, data }: RGBAImage, rects: number[][]) {
  const colours: number[][] = [];
  const pale = rects.filter(([x0, y0, x1, y1]) => {
    const light: number[] = [], chroma: number[] = [], seen: number[][] = [];
    const step = Math.max(1, Math.floor(Math.min(x1 - x0, y1 - y0) / 8));
    for (let y = Math.round(y0); y < y1; y += step) {
      for (let x = Math.round(x0); x < x1; x += step) {
        const o = (y * width + x) * 4, [l, a, b] = toLab(data[o], data[o + 1], data[o + 2]);
        light.push(l);
        chroma.push(Math.hypot(a, b));
        seen.push([data[o], data[o + 1], data[o + 2]]);
      }
    }
    const paper = light.length > 0 && median(light) >= PAPER.light && median(chroma) <= PAPER.chroma;
    if (paper) colours.push([0, 1, 2].map((c) => median(seen.map((colour) => colour[c]))));
    return paper;
  });
  return pale.length < PAPER.bands ? null : [0, 1, 2].map((c) => median(colours.map((colour) => colour[c])));
}

/** The frame that belongs to `window` if it is the photo of this film with its thick margin at the window's fourth to third corner. */
function fitFilm(source: RGBAImage, window: Quad, film: PrintProfile, prior: Quad | null, certain: boolean): FilmFit | null {
  const side = (film.width - film.photo.width) / 2, bottom = TOP_MARGIN_MM + film.photo.height;
  const inFilm: Point[] = [{ x: side, y: TOP_MARGIN_MM }, { x: film.width - side, y: TOP_MARGIN_MM }, { x: film.width - side, y: bottom }, { x: side, y: bottom }];
  const toImage = homography(inFilm, window);
  if (!toImage) return null;
  const place = (x: number, y: number) => applyHomography(toImage, { x, y });
  const wide = film.width + ROOM * 2, high = film.height + ROOM * 2;
  const around: Quad = [place(-ROOM, -ROOM), place(film.width + ROOM, -ROOM), place(film.width + ROOM, film.height + ROOM), place(-ROOM, film.height + ROOM)];
  if (!isConvexQuad(around)) return null;
  const flat = warpCard(source, around, Math.round(wide * SCALE), Math.round(high * SCALE));
  const mm = (value: number) => (value + ROOM) * SCALE, gap = 0.8;
  const paper = paperOf(flat, [[mm(side), mm(gap), mm(film.width - side), mm(TOP_MARGIN_MM - gap)], [mm(film.width - side + gap), mm(TOP_MARGIN_MM), mm(film.width - gap), mm(bottom)], [mm(side), mm(bottom + gap), mm(film.width - side), mm(film.height - gap)], [mm(gap), mm(TOP_MARGIN_MM), mm(side - gap), mm(bottom)]]);
  if (!paper) return null;
  const sides = [
    { vertical: false, at: 0, to: film.width }, { vertical: true, at: film.width, to: film.height },
    { vertical: false, at: film.height, to: film.width }, { vertical: true, at: 0, to: film.height }
  ].map(({ vertical, at, to }) => {
    const edge = faintEdge(flat, paper, vertical, mm(at), mm(0), mm(to));
    return { vertical, to, at: mm(at), edge: edge && Math.abs(edge.at - mm(at)) <= PLACE * SCALE ? edge : null };
  });
  const plain = sides.every(({ edge }) => edge), below = sides[2].edge?.strength ?? 0;
  for (let depth = THIN.from; !plain && !certain && depth <= THIN.to; depth += THIN.step) {
    const thin = faintEdge(flat, paper, false, mm(bottom + depth), mm(0), mm(film.width));
    if (thin && thin.strength > Math.max(below, CLEAR * 1.5) && Math.abs(thin.at - mm(bottom + depth)) <= THIN.reach * SCALE) return null;
  }
  const back = prior && homography(window, inFilm), known = back && prior.map((p) => applyHomography(back, p));
  const lines = sides.map(({ vertical, at, to, edge }) => {
    const axis = vertical ? "x" : "y", place = at / SCALE - ROOM;
    const near = !edge && known?.map((p, i) => [p, known[(i + 1) % 4]]).find((ends) => ends.every((p) => Math.abs(p[axis] - place) <= PRIOR));
    if (near) return { p: { x: mm(near[0].x), y: mm(near[0].y) }, d: { x: (near[1].x - near[0].x) * SCALE, y: (near[1].y - near[0].y) * SCALE } };
    const middle = edge?.at ?? at, half = (edge?.tilt ?? 0) * SCALE / 2;
    return vertical ? { p: { x: middle - half, y: mm(0) }, d: { x: half * 2, y: to * SCALE } } : { p: { x: mm(0), y: middle - half }, d: { x: to * SCALE, y: half * 2 } };
  });
  const corners = [0, 1, 2, 3].map((i) => lineIntersection(lines[(i + 3) % 4], lines[i]));
  if (corners.some((corner) => !corner)) return null;
  const quad = (corners as Point[]).map(({ x, y }) => place(x / SCALE - ROOM, y / SCALE - ROOM)) as Quad;
  const seen = sides.filter(({ edge }) => edge).length;
  return isConvexQuad(quad) ? { quad, window, kind: film.kind, seen, bottom: !!sides[2].edge, strength: sides.reduce((sum, { edge }) => sum + Math.min(20, edge?.strength ?? 0), 0) } : null;
}

/**
 * An instax print found by its photo instead of its paper. On a white table the frame can't be seen, but the photo in it
 * can, and film has fixed measurements. `windows` are quads that may be that photo; the first one's top is trusted
 * when no edge tells which way up it is. Sides nobody can see come from `prior`, the corner model's print, if it is close. A frame with all four edges
 * in place settles it. `certain` when the print is known to be a cheki: then a line below the photo is writing, not the end of a thin border.
 */
export function filmFromWindows(source: RGBAImage, windows: Quad[], prior: Quad | null, certain: boolean, films = PRINT_PROFILES): FilmFit | null {
  let best: FilmFit | null = null;
  for (const found of windows) {
    const window = snapQuad(source, found, WINDOW_BANDS).quad;
    for (const film of films) {
      for (let turn = 0; turn < 4; turn++) {
        const turned = [0, 1, 2, 3].map((i) => window[(i + turn) % 4]) as Quad;
        const shape = quadAspect(turned, source) / (film.photo.width / film.photo.height);
        if (Math.abs(Math.log(shape)) > SHAPE) continue;
        const fit = fitFilm(source, turned, film, prior, certain && film.kind === "mini");
        if (fit?.seen === 4) return fit;
        if (fit && (!best || fit.seen > best.seen || fit.seen === best.seen && fit.strength > best.strength * 1.1)) best = fit;
      }
    }
  }
  return best;
}
