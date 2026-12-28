import { dist, isConvexQuad, lineIntersection, Point, Quad, quadAspect, quadSkew } from "./geometry";
import { edgeSides, snapQuad } from "./outerSnap";
import { matchProfile } from "./profiles";
import { quadOverlap } from "./quadOverlap";
import type { RGBAImage } from "./raster";

/** Where paper is looked for just inside a side, and the table just outside, as shares of the print's size. */
const INSIDE = [0.012, 0.02, 0.028], OUTSIDE = [0.012, 0.02];
const SAMPLES = 48, CORNER = 0.05;
/** Two colours of one sheet in uneven light: about the same mixture, and this much brighter or darker at most. */
const SHEET = { mixture: 0.05, darker: 0.5, lighter: 1.8, least: 40 };
/** Share of a side with paper inside and no paper outside. */
const PLAIN = 0.7;
/** Sides that have to show the paper before another one is moved. */
const PROOF = 2;
/** How far (share of the print's size) a side is looked for around its place, how long paper and table have to go on there, and how many places have to agree on one line. */
const SEARCH = { reach: 0.28, run: 0.01, agree: 0.6, tolerance: 0.004, trials: 300 };
/** A side this close to where the paper ends is left to the finer search. */
const MOVED = 0.008;
/** How much nearer to a film's shape a move has to bring the outline, and how much when the side already lies on some edge: prints that touch or lie on each other have one there. */
const SHAPE = { gain: 0.01, onEdge: 0.03, most: 0.07 };
/** The table beside a print, a little further out than its shadow, and how alike it has to be beside two sides. */
const TABLE = { outside: [0.02, 0.035, 0.05], mixture: 0.08, ratio: 2.5 };
/** Outlines that overlap more than this show the same print. */
const SAME = 0.5;
/** The finer search afterwards. */
const FINE = [0.02, 0.01];

type Side = { a: Point; b: Point; nx: number; ny: number; length: number };

const sizeOf = (quad: Quad) => Math.sqrt(dist(quad[0], quad[1]) * dist(quad[1], quad[2]));

function sidesOf(quad: Quad): Side[] {
  const centre = { x: quad.reduce((sum, p) => sum + p.x, 0) / 4, y: quad.reduce((sum, p) => sum + p.y, 0) / 4 };
  return quad.map((a, i) => {
    const b = quad[(i + 1) % 4], length = dist(a, b), nx = (b.y - a.y) / length, ny = (a.x - b.x) / length;
    const out = nx * (a.x - centre.x) + ny * (a.y - centre.y) < 0 ? -1 : 1;
    return { a, b, nx: nx * out, ny: ny * out, length };
  });
}

/** The mean of a few pixels at `s` along a side and `t` pixels outside it, or null beyond the photo. */
function colourAt({ width, height, data }: RGBAImage, { a, b, nx, ny }: Side, s: number, t: number) {
  const x = Math.round(a.x + (b.x - a.x) * s + nx * t), y = Math.round(a.y + (b.y - a.y) * s + ny * t);
  if (x < 1 || y < 1 || x >= width - 1 || y >= height - 1) return null;
  const sum = [0, 0, 0];
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (let c = 0; c < 3; c++) sum[c] += data[((y + dy) * width + x + dx) * 4 + c];
  return sum.map((value) => value / 9);
}

const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1];
const total = (colour: number[]) => colour[0] + colour[1] + colour[2] + 1;

function isSheet(colour: number[], paper: number[]) {
  const a = total(colour), b = total(paper);
  return a >= b * SHEET.darker && a <= b * SHEET.lighter && colour.every((value, c) => Math.abs(value / a - paper[c] / b) <= SHEET.mixture);
}

const along = (i: number) => CORNER + (1 - 2 * CORNER) * i / (SAMPLES - 1);

/** The colour just inside each side, and the one that most sides share. */
function paperOf(source: RGBAImage, sides: Side[], size: number) {
  const inside = sides.map((side) => {
    const seen = Array.from({ length: SAMPLES }, (_, i) => INSIDE.map((share) => colourAt(source, side, along(i), -share * size))).flat().filter((colour) => !!colour);
    return seen.length < SAMPLES ? null : [0, 1, 2].map((c) => median(seen.map((colour) => colour![c])));
  });
  const groups = inside.map((one) => one ? inside.filter((other) => other && isSheet(other, one)) : []), best = groups.reduce((most, next) => next.length > most.length ? next : most);
  if (best.length < PROOF) return null;
  const paper = [0, 1, 2].map((c) => median(best.map((colour) => colour![c])));
  return Math.max(...paper) >= SHEET.least ? paper : null;
}

function isPlain(source: RGBAImage, side: Side, size: number, paper: number[]) {
  let good = 0, count = 0;
  for (let i = 0; i < SAMPLES; i++) {
    const inside = INSIDE.map((share) => colourAt(source, side, along(i), -share * size)), outside = OUTSIDE.map((share) => colourAt(source, side, along(i), share * size));
    if (inside.some((colour) => !colour) || outside.some((colour) => !colour)) continue;
    count++;
    if (inside.filter((colour) => isSheet(colour!, paper)).length >= 2 && outside.every((colour) => !isSheet(colour!, paper))) good++;
  }
  return count >= SAMPLES / 2 && good >= count * PLAIN;
}

function random(seed: number) {
  let state = seed;
  return () => (state = (state * 48271) % 2147483647) / 2147483647;
}

/** The line along which the paper ends near a side, or null when too few places agree. */
function whereItEnds(source: RGBAImage, side: Side, size: number, paper: number[]) {
  const step = Math.max(1, size * 0.002), reach = Math.round(size * SEARCH.reach / step), run = Math.max(3, Math.round(size * SEARCH.run / step)), ends: { s: number; t: number; i: number }[] = [];
  for (let i = 0; i < SAMPLES; i++) {
    const sheet = Array.from({ length: reach * 2 + 1 }, (_, k) => { const colour = colourAt(source, side, along(i), (k - reach) * step); return colour && isSheet(colour, paper); });
    for (let k = run; k + run <= sheet.length; k++) {
      if (sheet[k - 1] !== true || sheet[k] !== false) continue;
      const before = sheet.slice(k - run, k), after = sheet.slice(k, k + run);
      if (before.filter((is) => is === true).length >= run * 0.8 && after.filter((is) => is === false).length >= run * 0.8) ends.push({ s: along(i), t: (k - reach - 0.5) * step, i });
    }
  }
  if (new Set(ends.map(({ i }) => i)).size < SAMPLES * SEARCH.agree) return null;
  const tolerance = Math.max(1.5, size * SEARCH.tolerance), next = random(ends.length + 7);
  const near = (t0: number, slope: number, wide = tolerance) => ends.filter(({ s, t }) => Math.abs(t - t0 - slope * s) <= wide);
  let best: { t0: number; slope: number } | null = null, most = 0;
  for (let trial = 0; trial < SEARCH.trials; trial++) {
    const p = ends[Math.floor(next() * ends.length)], q = ends[Math.floor(next() * ends.length)];
    if (Math.abs(p.s - q.s) < 0.3) continue;
    const slope = (q.t - p.t) / (q.s - p.s), t0 = p.t - slope * p.s, count = new Set(near(t0, slope).map(({ i }) => i)).size;
    if (count > most) [best, most] = [{ t0, slope }, count];
  }
  if (!best || most < SAMPLES * SEARCH.agree) return null;
  const points = near(best.t0, best.slope), n = points.length, ms = points.reduce((sum, p) => sum + p.s, 0) / n, mt = points.reduce((sum, p) => sum + p.t, 0) / n;
  const slope = points.reduce((sum, p) => sum + (p.s - ms) * (p.t - mt), 0) / Math.max(1e-9, points.reduce((sum, p) => sum + (p.s - ms) ** 2, 0));
  return { from: mt - slope * ms, to: mt + slope * (1 - ms) };
}

function within({ x, y }: Point, quad: Quad) {
  const turns = quad.map((a, i) => { const b = quad[(i + 1) % 4]; return Math.sign((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x)); });
  return Math.abs(turns.reduce((sum, turn) => sum + turn, 0)) === 4;
}

/** How far an outline is from any film seen by any likely camera. */
function shapeError(quad: Quad, source: RGBAImage) {
  const aspect = quadAspect(quad, source);
  return matchProfile(Math.max(aspect, 1 / aspect)).error + quadSkew(quad, source);
}

function tableBeside(source: RGBAImage, side: Side, size: number) {
  const seen = Array.from({ length: SAMPLES }, (_, i) => TABLE.outside.map((share) => colourAt(source, side, along(i), share * size))).flat().filter((colour) => !!colour);
  return seen.length < SAMPLES ? null : [0, 1, 2].map((c) => median(seen.map((colour) => colour![c])));
}

function sameTable(one: number[] | null, other: number[] | null) {
  if (!one || !other) return false;
  const a = total(one), b = total(other);
  return Math.max(a, b) / Math.min(a, b) <= TABLE.ratio && one.every((value, c) => Math.abs(value / a - other[c] / b) <= TABLE.mixture);
}

/**
 * Moves the sides that don't run along the end of the paper. Just inside a true side is paper and just outside is not,
 * which holds for no other line of a print that lies alone. Where prints touch or lie on white, paper goes on beyond a
 * true side, so the move also has to bring the outline nearer to a film's shape, end at the same table as the sides
 * beside it, and stay out of the `others`. Null when nothing had to move. The sides are only about right afterwards.
 */
function towardsPaper(source: RGBAImage, quad: Quad, others: Quad[]): Quad | null {
  const size = sizeOf(quad), sides = sidesOf(quad), paper = size < 60 ? null : paperOf(source, sides, size);
  if (!paper) return null;
  const plain = sides.map((side) => isPlain(source, side, size, paper));
  if (plain.every(Boolean) || plain.filter(Boolean).length < PROOF) return null;
  const moved = sides.map(() => false);
  const lines = sides.map((side, i) => {
    const end = plain[i] ? null : whereItEnds(source, side, size, paper);
    const [from, to] = end && Math.max(Math.abs(end.from), Math.abs(end.to)) > MOVED * size ? [end.from, end.to] : [0, 0];
    moved[i] = from !== 0 || to !== 0;
    const p = { x: side.a.x + side.nx * from, y: side.a.y + side.ny * from }, q = { x: side.b.x + side.nx * to, y: side.b.y + side.ny * to };
    return { p, d: { x: q.x - p.x, y: q.y - p.y } };
  });
  const corners = moved.some(Boolean) ? lines.map((line, i) => lineIntersection(lines[(i + 3) % 4], line)) : [];
  if (!moved.some(Boolean) || !corners.every(Boolean) || !isConvexQuad(corners as Quad)) return null;
  /** The moved sides have to pass the test they failed, and the others must still pass it. */
  const next = sidesOf(corners as Quad), better = next.map((side) => isPlain(source, side, size, paper));
  if (!plain.every((was, i) => !was || better[i]) || better.filter(Boolean).length <= plain.filter(Boolean).length) return null;
  const onEdge = edgeSides(source, quad), gain = moved.some((is, i) => is && onEdge[i]) ? SHAPE.onEdge : SHAPE.gain, shape = shapeError(corners as Quad, source);
  if (shape > SHAPE.most || shape > shapeError(quad, source) - gain) return null;
  const tables = next.map((side) => tableBeside(source, side, size));
  if (moved.some((is, i) => is && ![(i + 1) % 4, (i + 3) % 4].some((beside) => !moved[beside] && sameTable(tables[i], tables[beside])))) return null;
  const reaches = moved.some((is, i) => is && [0.2, 0.5, 0.8].some((s) => {
    const { a, b, nx, ny } = next[i], point = { x: a.x + (b.x - a.x) * s - nx * size * 0.01, y: a.y + (b.y - a.y) * s - ny * size * 0.01 };
    return others.some((other) => within(point, other));
  }));
  return reaches ? null : corners as Quad;
}

/** The quad with every side at the end of its paper, or the quad itself where that already holds or can't be told. */
export function ontoPaper(source: RGBAImage, quad: Quad, prints: Quad[]) {
  const moved = towardsPaper(source, quad, prints.filter((other) => other !== quad && quadOverlap(other, quad) < SAME));
  return moved ? snapQuad(source, moved, FINE, false).quad : quad;
}
