import { warpCard } from "./chekiVision";
import { applyHomography, dist, homography, isConvexQuad, lineIntersection, Point, Quad, quadAspect } from "./geometry";
import { TOP_MARGIN_MM } from "./innerPhoto";
import { sidesOnEdge, snapQuad } from "./outerSnap";
import { toLab } from "./photoNeutral";
import { PRINT_PROFILES, PrintProfile } from "./profiles";
import { downscale, RGBAImage } from "./raster";

/** Millimetres of table kept around the frame, and pixels per millimetre of the flattened print. */
const ROOM = 5, SCALE = 10;
/** Relative difference between the window's shape and the film's. Square, mini and wide lie far apart, and at a steep angle the shape is only roughly known. */
export const SHAPE = 0.1;
/** Window corners may be this far off (share of the print) before they are laid onto the visible photo edge. Near ones are tried first, since a wide search can end on a line further out. */
const WINDOW_BANDS = [[0.03, 0.0125], [0.1, 0.04, 0.0125]];
/** The search runs on a copy of this size, and only its result is laid exactly onto the edge in the photo itself. */
const SEARCH_SIDE = 1200, FINAL_BAND = [0.008];
/** Windows whose corners lie closer together than this share of their size are the same. */
const SAME_WINDOW = 0.004;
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
/** What is looked at just inside the photo (mm), how unlike paper it must be, and how much of it. */
const INSIDE = { from: 0.5, depth: 2.5, along: 40, across: 4, differs: 24, dim: 0.2, share: 0.3 };
/** Sides of the photo that must be clear. One less will do when all four edges of the paper were seen. */
const NEEDED = 4;
const PAPER = { light: 45, chroma: 30, bands: 3, samples: 12, uneven: 2.2, mixture: 0.06, lit: 60, brightest: 0.8, above: 0.92 };

export type FilmFit = { quad: Quad; window: Quad; kind: PrintProfile["kind"]; /** Sides whose faint edge was really seen, and whether the one below the thick margin is among them. */ seen: number; bottom: boolean; strength: number; /** Sides of the photo, and of the paper, that lie on a clear line. */ photo: number; paper: number; /** How far the photo's shape is from the film's, as a share. */ shape: number };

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

const middle = (colours: number[][]) => [0, 1, 2].map((c) => median(colours.map((colour) => colour[c])));
/** Two colours that one sheet may have in uneven light: the same mixture, and not too far apart in brightness. */
function sameSheet(one: number[], other: number[]) {
  const a = one[0] + one[1] + one[2] + 1, b = other[0] + other[1] + other[2] + 1;
  return Math.max(a, b) / Math.min(a, b) <= PAPER.uneven && one.every((value, c) => Math.abs(value / a - other[c] / b) <= PAPER.mixture);
}

/**
 * The colour of the paper between window and edge, or null when too few of the four margins look like it. In plain light
 * paper is pale. In a coloured or dim room it is not, but the margins still match, and nothing in the photo is brighter
 * in any colour.
 */
function paperOf({ width, height, data }: RGBAImage, place: (x: number, y: number) => Point, margins: number[][], photo: number[]) {
  const seenIn = ([x0, y0, x1, y1]: number[]) => {
    const seen: number[][] = [];
    for (let i = 0; i < PAPER.samples; i++) {
      for (let j = 0; j < PAPER.samples; j++) {
        const { x, y } = place(x0 + (x1 - x0) * (i + 0.5) / PAPER.samples, y0 + (y1 - y0) * (j + 0.5) / PAPER.samples), column = Math.floor(x), row = Math.floor(y);
        if (column >= 0 && row >= 0 && column < width && row < height) seen.push(Array.from(data.subarray((row * width + column) * 4, (row * width + column) * 4 + 3)));
      }
    }
    return seen;
  };
  const sheets = margins.map(seenIn).filter((seen) => seen.length), colours = sheets.map(middle);
  const pale = colours.filter((_, i) => {
    const labs = sheets[i].map(([r, g, b]) => toLab(r, g, b));
    return median(labs.map(([l]) => l)) >= PAPER.light && median(labs.map(([, a, b]) => Math.hypot(a, b))) <= PAPER.chroma;
  });
  if (pale.length >= PAPER.bands) return middle(pale);
  const alike = colours.map((one) => colours.filter((other) => sameSheet(one, other))).reduce((best, next) => next.length > best.length ? next : best, []);
  if (alike.length < PAPER.bands) return null;
  const paper = middle(alike), inside = seenIn(photo), bright = [0, 1, 2].map((c) => inside.map((colour) => colour[c]).sort((a, b) => a - b)[Math.floor(inside.length * PAPER.brightest)] ?? 0);
  return Math.max(...paper) >= PAPER.lit && paper.every((value, c) => value >= bright[c] * PAPER.above) ? paper : null;
}

/**
 * How many of the photo's clear sides really have a photo inside them. A photo that is white along one side has no edge
 * there, and the paper's own edge gets taken for it, with nothing but paper inside.
 */
function sidesOfPhoto({ width, height, data }: RGBAImage, place: (x: number, y: number) => Point, paper: number[], clear: boolean[], strips: number[][]) {
  return clear.filter((found, side) => {
    if (!found) return false;
    const [x0, y0, x1, y1] = strips[side];
    let picture = 0, count = 0;
    for (let i = 0; i < INSIDE.along; i++) {
      for (let j = 0; j < INSIDE.across; j++) {
        const u = (i + 0.5) / INSIDE.along, v = (j + 0.5) / INSIDE.across, upright = side % 2 === 1;
        const { x, y } = place(x0 + (x1 - x0) * (upright ? v : u), y0 + (y1 - y0) * (upright ? u : v)), column = Math.floor(x), row = Math.floor(y);
        if (column < 0 || row < 0 || column >= width || row >= height) continue;
        const o = (row * width + column) * 4;
        count++;
        if (Math.hypot(data[o] - paper[0], data[o + 1] - paper[1], data[o + 2] - paper[2]) > Math.min(INSIDE.differs, INSIDE.dim * Math.max(...paper))) picture++;
      }
    }
    return picture >= INSIDE.share * count;
  }).length;
}

/** The frame that belongs to `window` if it is the photo of this film with its thick margin at the window's fourth to third corner. */
function fitFilm(source: RGBAImage, window: Quad, clear: boolean[], shape: number, film: PrintProfile, prior: Quad | null, certain: boolean): FilmFit | null {
  const side = (film.width - film.photo.width) / 2, bottom = TOP_MARGIN_MM + film.photo.height, right = film.width - side, gap = 0.8;
  const inFilm: Point[] = [{ x: side, y: TOP_MARGIN_MM }, { x: right, y: TOP_MARGIN_MM }, { x: right, y: bottom }, { x: side, y: bottom }];
  const toImage = homography(inFilm, window);
  if (!toImage) return null;
  const place = (x: number, y: number) => applyHomography(toImage, { x, y });
  if (!isConvexQuad([place(-ROOM, -ROOM), place(film.width + ROOM, -ROOM), place(film.width + ROOM, film.height + ROOM), place(-ROOM, film.height + ROOM)])) return null;
  const paper = paperOf(source, place, [[side, gap, right, TOP_MARGIN_MM - gap], [right + gap, TOP_MARGIN_MM, film.width - gap, bottom], [side, bottom + gap, right, film.height - gap], [gap, TOP_MARGIN_MM, side - gap, bottom]], [side, TOP_MARGIN_MM, right, bottom]);
  if (!paper) return null;
  const deep = INSIDE.from + INSIDE.depth;
  const photo = sidesOfPhoto(source, place, paper, clear, [
    [side, TOP_MARGIN_MM + INSIDE.from, right, TOP_MARGIN_MM + deep], [right - deep, TOP_MARGIN_MM, right - INSIDE.from, bottom],
    [side, bottom - deep, right, bottom - INSIDE.from], [side + INSIDE.from, TOP_MARGIN_MM, side + deep, bottom]
  ]);
  if (photo < NEEDED - 1) return null;
  /** The edge near one straight line of the film, seen in a flattened strip along it. All in mm. */
  const edgeAt = (vertical: boolean, at: number, to: number) => {
    const from = at - ROOM, until = at + ROOM;
    const strip: Quad = vertical ? [place(from, 0), place(until, 0), place(until, to), place(from, to)] : [place(0, from), place(to, from), place(to, until), place(0, until)];
    const wide = Math.round(ROOM * 2 * SCALE), long = Math.round(to * SCALE);
    const edge = faintEdge(warpCard(source, strip, vertical ? wide : long, vertical ? long : wide), paper, vertical, ROOM * SCALE, 0, long);
    return edge && { at: at - ROOM + edge.at / SCALE, tilt: edge.tilt, strength: edge.strength };
  };
  const sides = [
    { vertical: false, at: 0, to: film.width }, { vertical: true, at: film.width, to: film.height },
    { vertical: false, at: film.height, to: film.width }, { vertical: true, at: 0, to: film.height }
  ].map(({ vertical, at, to }) => {
    const edge = edgeAt(vertical, at, to);
    return { vertical, to, at, edge: edge && Math.abs(edge.at - at) <= PLACE ? edge : null };
  });
  const seen = sides.filter(({ edge }) => edge).length, below = sides[2].edge?.strength ?? 0;
  if (seen < HOPELESS || photo < NEEDED && seen < 4) return null;
  for (let depth = THIN.from; !certain && !(below && seen >= 3) && depth <= THIN.to; depth += THIN.step) {
    const thin = edgeAt(false, bottom + depth, film.width);
    if (thin && thin.strength > Math.max(below, CLEAR * 1.5) && Math.abs(thin.at - bottom - depth) <= THIN.reach) return null;
  }
  const back = prior && homography(window, inFilm), known = back && prior.map((p) => applyHomography(back, p));
  const lines = sides.map(({ vertical, at, to, edge }) => {
    const axis = vertical ? "x" : "y";
    const near = !edge && known?.map((p, i) => [p, known[(i + 1) % 4]]).find((ends) => ends.every((p) => Math.abs(p[axis] - at) <= PRIOR));
    if (near) return { p: near[0], d: { x: near[1].x - near[0].x, y: near[1].y - near[0].y } };
    const middle = edge?.at ?? at, half = (edge?.tilt ?? 0) / 2;
    return vertical ? { p: { x: middle - half, y: 0 }, d: { x: half * 2, y: to } } : { p: { x: 0, y: middle - half }, d: { x: to, y: half * 2 } };
  });
  const corners = [0, 1, 2, 3].map((i) => lineIntersection(lines[(i + 3) % 4], lines[i]));
  if (corners.some((corner) => !corner)) return null;
  const quad = (corners as Point[]).map(({ x, y }) => place(x, y)) as Quad;
  return isConvexQuad(quad) ? { quad, window, kind: film.kind, seen, photo, shape, paper: sidesOnEdge(source, quad), bottom: !!sides[2].edge, strength: sides.reduce((sum, { edge }) => sum + Math.min(20, edge?.strength ?? 0), 0) } : null;
}

/** Where the photo of each film that has about the shape of `quad` lies inside it, whichever way up. */
export function windowsInside(source: RGBAImage, quad: Quad, films = PRINT_PROFILES): Quad[] {
  return films.flatMap(({ width, height, photo }) => [0, 1, 2, 3].flatMap((turn) => {
    const card = [0, 1, 2, 3].map((i) => quad[(i + turn) % 4]) as Quad;
    if (Math.abs(Math.log(quadAspect(card, source) / (width / height))) > SHAPE * 2) return [];
    const toImage = homography([{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }], card);
    const x = (width - photo.width) / 2, right = x + photo.width, bottom = TOP_MARGIN_MM + photo.height;
    return toImage ? [[{ x, y: TOP_MARGIN_MM }, { x: right, y: TOP_MARGIN_MM }, { x: right, y: bottom }, { x, y: bottom }].map((p) => applyHomography(toImage, p)) as Quad] : [];
  }));
}

function* photoEdges(source: RGBAImage, guesses: Quad[]) {
  const seen: Quad[] = [], { image: small, scale } = downscale(source, SEARCH_SIDE);
  const times = (quad: Quad, by: number) => quad.map(({ x, y }) => ({ x: x * by, y: y * by })) as Quad;
  for (const bands of WINDOW_BANDS) {
    for (const guess of guesses) {
      const near = times(snapQuad(small, times(guess, scale), bands, false).quad, 1 / scale), size = Math.max(...near.map((p, i) => dist(p, near[(i + 1) % 4])));
      if (!isConvexQuad(near) || seen.some((other) => other.every((p, i) => dist(p, near[i]) < SAME_WINDOW * size))) continue;
      seen.push(near);
      const { quad, sides } = snapQuad(source, near, FINAL_BAND, false);
      if (isConvexQuad(quad)) yield { quad, clear: sides, wide: bands !== WINDOW_BANDS[0] };
    }
  }
}

/** Edges in place, less one for every 5% the photo's shape is off. */
const proof = ({ seen, photo, paper, shape, strength }: FilmFit) => seen + photo + paper - shape * 20 + strength / 100;
/** A photo and a frame with all edges in place and this close to the film's shape need no comparison with others. */
const PROVEN = { shape: 0.03, paper: 3 };
/** Fewer edges than this prove nothing, so the rest need not be looked at. */
const HOPELESS = 2;

/**
 * An instax print found by its photo instead of its paper. On a white table the frame can hardly be seen, but the photo
 * in it can, and film has fixed measurements. `guesses` are quads that may be about where that photo is; the first one's
 * top is trusted when no edge tells which way up it is. Sides nobody can see come from `prior`, the corner model's
 * print, if it is close. A photo and a frame with all their edges in place settle it. `certain` when the print is known
 * to be a cheki: then a line below the photo is writing, not the end of a thin border.
 */
export function filmFromWindows(source: RGBAImage, guesses: Quad[], prior: Quad | null, certain: boolean, films = PRINT_PROFILES): FilmFit | null {
  let best: FilmFit | null = null, most = 0;
  for (const { quad: window, clear, wide } of photoEdges(source, guesses)) {
    if (wide && best && best.seen === 4 && best.photo === NEEDED && best.shape <= PROVEN.shape) return best;
    for (const film of films) {
      for (let turn = 0; turn < 4; turn++) {
        const turned = [0, 1, 2, 3].map((i) => window[(i + turn) % 4]) as Quad;
        const shape = Math.abs(Math.log(quadAspect(turned, source) / (film.photo.width / film.photo.height)));
        if (shape > SHAPE) continue;
        const fit = fitFilm(source, turned, [0, 1, 2, 3].map((i) => clear[(i + turn) % 4]), shape, film, prior, certain && film.kind === "mini");
        if (!fit) continue;
        const value = proof(fit);
        if (fit.seen === 4 && fit.photo === 4 && fit.paper >= PROVEN.paper && shape <= PROVEN.shape) return fit;
        if (value > most) [best, most] = [fit, value];
      }
    }
  }
  return best;
}
