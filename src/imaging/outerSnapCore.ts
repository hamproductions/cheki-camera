import { dist, isConvexQuad, Point, polygonArea, Quad } from "./geometry";
import { RGBAImage } from "./raster";
import { constrainChekiQuad } from "./chekiBoundary";
import { openOuterProfiles, ProfileSampler } from "./outerProfile";

type ProfileImage = RGBAImage & { sample: ProfileSampler };

const SNAP = {
  /** Search half-width on each side of the model's line, as a share of the print's size; the second pass narrows it. */
  bands: [0.07, 0.025, 0.01],
  minBand: 6,
  samples: 128,
  corner: 0.06,
  gap: 2,
  minStep: 9,
  peaks: 6,
  strength: 60,
  tolerance: 0.0022,
  minTolerance: 1,
  trials: 400,
  nearBias: 0.35,
  support: 0.45,
  border: 0.015,
  mixed: 0.95,
  maxBow: 0.006,
  /** Where to look beyond a side that shows no edge, as shares of the print's size, nearest first. */
  outward: [0.06, 0.12, 0.18],
  outwardBand: 0.04
};
/** For a quad already on its edges: less than a cheki's side margin, so that it cannot jump onto the photo window. */
const SETTLED_BANDS = [0.03, 0.0125];
/** How far a side may still move when its edge is confirmed. */
const ON_EDGE = 0.012;
/** The detection's own pick and the first few alternatives; a fallback scan can offer dozens of guesses. */
const MAX_SNAPPED = 6;

type Peak = { sample: number; u: number; t: number; weight: number; polarity: 1 | -1 };
type Curve = { offset: number; slope: number; bow: number };
type Side = { a: Point; b: Point; nx: number; ny: number };
type Line = { p: Point; q: Point };

/** u runs from -1 to 1 along the side and t outward from the model's line, so bow is the bulge at the middle. */
const depth = ({ offset, slope, bow }: Curve, u: number) => offset + slope * u + bow * (1 - u * u);

/** Sharp colour steps across the side at one place along it, located to a fraction of a pixel. */
function peaksAt(image: ProfileImage, { a, b, nx, ny }: Side, s: number, band: number) {
  const reach = Math.ceil(band) + SNAP.gap + 1;
  const colors = image.sample({ a, b, nx, ny }, s, band);
  const inside = colors.filter((color, i) => Number.isFinite(color[0]) && Math.abs(i - reach) <= band).length;
  if (inside < band) return null;
  const steps = colors.map((_, i) => {
    let d = 0, luma = 0;
    for (let c = 0; c < 3; c++) {
      let before = 0, after = 0;
      for (let g = 1; g <= SNAP.gap; g++) {
        before += colors[i - g]?.[c] ?? NaN;
        after += colors[i + g]?.[c] ?? NaN;
      }
      const change = (after - before) / SNAP.gap;
      d += change * change;
      luma += change;
    }
    return { size: Math.sqrt(d) || 0, polarity: (luma > 0 ? 1 : -1) as 1 | -1 };
  });
  const found: { t: number; size: number; polarity: 1 | -1 }[] = [];
  for (let i = SNAP.gap; i < colors.length - SNAP.gap; i++) {
    const { size, polarity } = steps[i], before = steps[i - 1].size, after = steps[i + 1].size;
    if (size < SNAP.minStep || size < before || size <= after || Math.abs(i - reach) > band) continue;
    const bend = before - 2 * size + after;
    found.push({ t: i - reach + (bend ? (before - after) / (2 * bend) : 0), size, polarity });
  }
  return found.sort((x, y) => y.size - x.size).slice(0, SNAP.peaks);
}

function support(peaks: Peak[], curve: Curve, tolerance: number) {
  const best = new Map<number, Peak & { error: number }>();
  for (const peak of peaks) {
    const error = Math.abs(peak.t - depth(curve, peak.u));
    if (error > tolerance || error >= (best.get(peak.sample)?.error ?? Infinity)) continue;
    best.set(peak.sample, { ...peak, error });
  }
  return Array.from(best.values());
}

function leastSquares(points: (Peak & { error: number })[], tolerance: number, maxBow: number): Curve | null {
  const m = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
  for (const { u, t, weight, error } of points) {
    const w = weight * (1 - (error / tolerance) ** 2) ** 2 + 1e-6;
    const basis = [1, u, 1 - u * u, t];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) m[r][c] += w * basis[r] * basis[c];
  }
  for (let c = 0; c < 3; c++) {
    let pivot = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(m[r][c]) > Math.abs(m[pivot][c])) pivot = r;
    if (Math.abs(m[pivot][c]) < 1e-9) return null;
    [m[c], m[pivot]] = [m[pivot], m[c]];
    for (let r = 0; r < 3; r++) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let k = c; k < 4; k++) m[r][k] -= f * m[c][k];
    }
  }
  const [offset, slope, bow] = m.map((row, i) => row[3] / row[i]);
  return { offset, slope, bow: Math.max(-maxBow, Math.min(maxBow, bow)) };
}

function random(seed: number) {
  let state = seed;
  return () => (state = (state * 48271) % 2147483647) / 2147483647;
}

function rankLine(peaks: Peak[], offset: number, slope: number, tolerance: number) {
  let score = 0, sample = -1, closest = Infinity, weight = 0;
  for (const peak of peaks) {
    const error = Math.abs(peak.t - (offset + slope * peak.u));
    if (error > tolerance) continue;
    if (peak.sample !== sample) {
      score += weight;
      sample = peak.sample;
      closest = Infinity;
    }
    if (error < closest) {
      closest = error;
      weight = peak.weight * (1 - 0.5 * (error / tolerance) ** 2);
    }
  }
  return score + weight;
}

/**
 * The straight edge most places along the side agree on. A line whose steps all go the same way (light to dark
 * or dark to light) is preferred; a borderless print changes direction with its picture, so a mixed line can win
 * when it has clearly more support. Lines nearer the model's get a bonus, so a sleeve edge further out doesn't
 * take over.
 */
function fitSide(peaks: Peak[], band: number, tolerance: number, length: number, trials: number) {
  const stepping = (polarity: number) => polarity ? peaks.filter((peak) => peak.polarity === polarity) : peaks;
  let best: { curve: Curve; rank: number; polarity: number } | null = null;
  for (const polarity of [1, -1, 0]) {
    const same = stepping(polarity);
    if (same.length < 8) continue;
    const next = random(same.length + 7);
    for (let i = 0; i < trials; i++) {
      const p = same[Math.floor(next() * same.length)], q = same[Math.floor(next() * same.length)];
      if (Math.abs(p.u - q.u) < 0.35) continue;
      const slope = (q.t - p.t) / (q.u - p.u);
      const curve = { offset: p.t - slope * p.u, slope, bow: 0 };
      if (Math.abs(slope) > band) continue;
      const rank = rankLine(same, curve.offset, curve.slope, tolerance) * (1 - SNAP.nearBias * Math.min(1, Math.abs(curve.offset) / band)) * (polarity ? 1 : SNAP.mixed);
      if (!best || rank > best.rank) best = { curve, rank, polarity };
    }
  }
  if (!best) return null;
  const same = stepping(best.polarity);
  let curve = best.curve;
  for (const width of [tolerance * 1.6, tolerance * 1.2, tolerance, tolerance]) {
    const refit = leastSquares(support(same, curve, width), width, SNAP.maxBow * length);
    if (!refit) break;
    curve = refit;
  }
  return { curve, inliers: support(same, curve, tolerance * 1.5).length };
}

/** The edge near one side of the model's quad as a line, or null when it isn't visible along enough of the side. */
function snapSide(image: ProfileImage, side: Side, size: number, share: number, samples = SNAP.samples, trials = SNAP.trials, minSupport = SNAP.support): Line | null {
  const band = Math.max(SNAP.minBand, size * share);
  const length = dist(side.a, side.b);
  const peaks: Peak[] = [];
  let usable = 0;
  for (let sample = 0; sample < samples; sample++) {
    const s = SNAP.corner + (1 - 2 * SNAP.corner) * sample / (samples - 1);
    const found = peaksAt(image, side, s, band);
    if (!found) continue;
    usable++;
    for (const { t, size: step, polarity } of found) peaks.push({ sample, u: 2 * s - 1, t, weight: Math.min(step, SNAP.strength), polarity });
  }
  const fit = usable >= samples / 2 ? fitSide(peaks, band, Math.max(SNAP.minTolerance, size * SNAP.tolerance), length, trials) : null;
  if (!fit || fit.inliers < usable * minSupport) return null;
  const at = (u: number): Point => {
    const s = (u + 1) / 2, t = depth(fit.curve, u);
    return { x: side.a.x + (side.b.x - side.a.x) * s + side.nx * t, y: side.a.y + (side.b.y - side.a.y) * s + side.ny * t };
  };
  return { p: at(-0.6), q: at(0.6) };
}

function intersect(first: Line, second: Line): Point | null {
  const ax = first.q.x - first.p.x, ay = first.q.y - first.p.y, bx = second.q.x - second.p.x, by = second.q.y - second.p.y;
  const cross = ax * by - ay * bx;
  if (Math.abs(cross) < 1e-6) return null;
  const k = ((second.p.x - first.p.x) * by - (second.p.y - first.p.y) * bx) / cross;
  return { x: first.p.x + ax * k, y: first.p.y + ay * k };
}

/** A side lying along the photo's own border has no background beyond it to find an edge against. */
function onBorder({ width, height }: RGBAImage, a: Point, b: Point) {
  const x = width * SNAP.border, y = height * SNAP.border;
  return a.x < x && b.x < x || a.x > width - x && b.x > width - x || a.y < y && b.y < y || a.y > height - y && b.y > height - y;
}

function sidesOf(quad: Quad): Side[] {
  const centre = { x: quad.reduce((sum, p) => sum + p.x, 0) / 4, y: quad.reduce((sum, p) => sum + p.y, 0) / 4 };
  return quad.map((a, i) => {
    const b = quad[(i + 1) % 4], length = dist(a, b);
    const nx = (b.y - a.y) / length, ny = (a.x - b.x) / length;
    const flip = nx * ((a.x + b.x) / 2 - centre.x) + ny * ((a.y + b.y) / 2 - centre.y) < 0 ? -1 : 1;
    return { a, b, nx: nx * flip, ny: ny * flip };
  });
}

/** Corners where neighbouring lines cross; a side without a line keeps the quad's own. */
function cornersFrom(quad: Quad, lines: (Line | null)[], reach: number) {
  const own = (i: number): Line => ({ p: quad[i], q: quad[(i + 1) % 4] });
  return quad.map((corner, i) => {
    const before = lines[(i + 3) % 4], after = lines[i];
    if (!before && !after) return corner;
    const moved = intersect(before ?? own((i + 3) % 4), after ?? own(i));
    return moved && dist(moved, corner) <= reach ? moved : corner;
  }) as Quad;
}

function pass(image: ProfileImage, quad: Quad, share: number) {
  const size = Math.sqrt(polygonArea(quad));
  const lines = sidesOf(quad).map((side) => onBorder(image, side.a, side.b) ? null : snapSide(image, side, size, share));
  return { quad: cornersFrom(quad, lines, Math.max(SNAP.minBand, size * share) * 2), sides: lines.map((line) => !!line) };
}

function passes(image: ProfileImage, quad: Quad, shares: number[]) {
  let current = { quad, sides: [false, false, false, false] };
  for (const share of shares) {
    const next = pass(image, current.quad, share);
    current = { quad: next.quad, sides: next.sides.map((found, i) => found || current.sides[i]) };
  }
  return current;
}

/**
 * A side with no edge under it usually means the model stopped inside the print, with the same picture on both
 * sides of its line. Moves each such side to the first long straight edge further out.
 */
function reachOut(image: ProfileImage, quad: Quad, found: boolean[]) {
  const size = Math.sqrt(polygonArea(quad));
  const lines = sidesOf(quad).map((side, i) => {
    if (found[i] || onBorder(image, side.a, side.b)) return null;
    for (const share of SNAP.outward) {
      const dx = side.nx * size * share, dy = side.ny * size * share;
      const line = snapSide(image, { ...side, a: { x: side.a.x + dx, y: side.a.y + dy }, b: { x: side.b.x + dx, y: side.b.y + dy } }, size, SNAP.outwardBand);
      if (line) return line;
    }
    return null;
  });
  return lines.some((line) => line) ? cornersFrom(quad, lines, size * 0.4) : null;
}

/**
 * Moves a print's four corners onto its visible outer edges: sub-pixel edge points along each side of the
 * model's quad, a robust line through them, and corners where neighbouring lines cross. A side with a weak or
 * hidden edge keeps the model's line.
 */
function snapQuadInternal(image: ProfileImage, quad: Quad, bands = SNAP.bands, outward = true): { quad: Quad; sides: boolean[] } {
  const near = passes(image, quad, bands);
  const wider = near.sides.every(Boolean) || !outward ? null : reachOut(image, near.quad, near.sides);
  if (!wider) return near;
  const settled = passes(image, wider, bands.slice(1));
  return { quad: settled.quad, sides: settled.sides.map((found, i) => found || near.sides[i]) };
}

type Detected = { quad: Quad | null; candidates?: Quad[]; innerCandidates?: Quad[]; selectionCandidates?: Quad[] };

function overlapsPrint(a: Quad, b: Quad) {
  const span = (quad: Quad, axis: "x" | "y") => [Math.min(...quad.map((p) => p[axis])), Math.max(...quad.map((p) => p[axis]))];
  return (["x", "y"] as const).every((axis) => {
    const first = span(a, axis), second = span(b, axis);
    return Math.max(first[0], second[0]) < Math.min(first[1], second[1]);
  });
}

/** Snaps the quads a person can pick from, so a print chosen from several is as exact as the first. */
function snapDetectedInternal<T extends Detected>(image: ProfileImage, detected: T, refine?: (quad: Quad) => Quad): T {
  const done = new Map<Quad, Quad>();
  const snap = (quad: Quad) => {
    const known = done.get(quad);
    if (known) return known;
    if (done.size >= MAX_SNAPPED) return quad;
    const refined = refine ? refine(quad) : snapQuadInternal(image, quad).quad;
    const index = detected.candidates?.indexOf(quad) ?? -1;
    const overlaps = detected.candidates?.some((other) => other !== quad && overlapsPrint(quad, other));
    const inner = overlaps ? null : detected.innerCandidates?.[index];
    const snapped = inner ? constrainChekiQuad(quad, inner, refined, paleSides(image, quad)) : refined;
    done.set(quad, snapped);
    return snapped;
  };
  return {
    ...detected,
    quad: detected.quad && snap(detected.quad),
    candidates: detected.candidates?.map(snap),
    selectionCandidates: detected.selectionCandidates?.map(snap)
  };
}

function refineBromideInternal(image: ProfileImage, quad: Quad, protectBorder = true): Quad {
  const size = Math.sqrt(polygonArea(quad));
  const samples = 40;
  if (size < samples) return quad;
  const protectedSides = protectBorder ? paleSides(image, quad) : [false, false, false, false];
  const lines = sidesOf(quad).map((side, i) => {
    if (onBorder(image, side.a, side.b)) return null;
    const keepsBorder = (line: Line | null) => {
      if (!line || !protectedSides[i]) return !!line;
      const offset = (p: Point) => (p.x - side.a.x) * side.nx + (p.y - side.a.y) * side.ny;
      const first = offset(line.p), last = offset(line.q), slope = (last - first) / 3;
      return Math.min(first - slope, last + slope) >= -0.5;
    };
    const near = snapSide(image, side, size, 0.04, samples, 64, 0.65);
    if (keepsBorder(near)) return near;
    const shift = size * 0.085;
    const move = (p: Point) => ({ x: p.x + side.nx * shift, y: p.y + side.ny * shift });
    const outer = snapSide(image, { ...side, a: move(side.a), b: move(side.b) }, size, 0.055, samples, 64, 0.65);
    return keepsBorder(outer) ? outer : null;
  });
  const refined = cornersFrom(quad, lines, size * 0.18);
  return isConvexQuad(refined) && refined.every(({ x, y }) => x >= 0 && y >= 0 && x <= image.width && y <= image.height) ? refined : quad;
}

function paleSides(image: ProfileImage, quad: Quad) {
  return sidesOf(quad).map((side) => {
    let pale = 0;
    for (const along of [0.25, 0.5, 0.75]) {
      const colors = image.sample(side, along, 4), center = (colors.length - 1) / 2;
      const a = colors[center - 3], b = colors[center + 3];
      const white = (color: number[]) => color.every((v) => v >= 170) && Math.max(...color) - Math.min(...color) <= 50;
      if (white(a) && white(b) && Math.hypot(...a.map((v, i) => v - b[i])) <= SNAP.strength) pale++;
    }
    return pale >= 2;
  });
}

function withProfiles<T>(image: RGBAImage, operation: (source: ProfileImage) => T): T {
  const profiles = openOuterProfiles(image);
  try { return operation({ ...image, sample: profiles.sample }); }
  finally { profiles.close(); }
}

/** `outward`: whether a side without an edge is looked for further out. */
export const snapQuad = (image: RGBAImage, quad: Quad, bands?: number[], outward?: boolean) => withProfiles(image, (source) => snapQuadInternal(source, quad, bands, outward));
export const snapDetected = <T extends Detected>(image: RGBAImage, detected: T, refine?: (quad: Quad) => Quad): T => !detected.quad && !detected.candidates?.length && !detected.selectionCandidates?.length ? detected : withProfiles(image, (source) => snapDetectedInternal(source, detected, refine));
/** Last correction of corners the model's own refinement has already placed. A side without an edge under it still looks further out, never further in. */
export const settleDetected = <T extends Detected>(image: RGBAImage, detected: T): T => withProfiles(image, (source) => snapDetectedInternal(source, detected, (quad) => snapQuadInternal(source, quad, SETTLED_BANDS).quad));

/** Which of a quad's sides lie on a visible straight edge. */
export const edgeSides = (image: RGBAImage, quad: Quad) => withProfiles(image, (source) => {
  const size = Math.sqrt(polygonArea(quad));
  return sidesOf(quad).map((side) => !!snapSide(source, side, size, ON_EDGE));
});
export const sidesOnEdge = (image: RGBAImage, quad: Quad) => edgeSides(image, quad).filter(Boolean).length;

export const refineBromide = (image: RGBAImage, quad: Quad): Quad => withProfiles(image, (source) => refineBromideInternal(source, quad));

export const refineBromides = (image: RGBAImage, quads: Quad[]): Quad[] => !quads.length ? [] : withProfiles(image, (source) => quads.map((quad) => refineBromideInternal(source, quad, !quads.some((other) => other !== quad && overlapsPrint(quad, other)))));
