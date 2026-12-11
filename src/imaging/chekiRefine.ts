import { Point, Quad } from "./geometry";

export type StripSampler = (matrix: number[], width: number, height: number, columns: number, rows: number) => Float32Array;
type Tap = { index: number; weight: number };
type Candidate = { sign: number; mid: number; tilt: number; strength: number };
type Size = { width: number; height: number };

const BAND = 0.04;
const CORE = 0.02;
const RELATIVE_STRENGTH = 0.3;
const NESTED_MIN = 0.015;
const NESTED_MAX = 0.035;
const NESTED_STRENGTH = 10;
const END_TRIM = 0.08;
const MAX_COLUMNS = 48;
const MIN_COLUMNS = 8;
const ROWS = 25;
const MIN_HALF = 3;
const MIN_STRENGTH = 3;
const STRENGTH_CAP = 40;
const MIN_COVERAGE = 0.5;
const MIN_VALID_ROWS = 0.6;
const MAX_ANGLE = (5 * Math.PI) / 180;
const MAX_OFFSET = 0.9;
const SNAP_ROWS = 2;
const FIT_TOLERANCE = 1;
const MAX_CORNER_MOVE = 1.5;
const TAP_EPSILON = 1e-3;
const VALID_COVERAGE = 0.999;

export const roundEven = (value: number) => {
  const rounded = Math.round(value);
  return Math.abs(value % 1) === 0.5 && rounded % 2 !== 0 ? rounded - 1 : rounded;
};

export function resizeTaps(source: number, target: number, area: boolean): Tap[][] {
  const scale = source / target;
  return Array.from({ length: target }, (_, cell) => {
    if (!area) {
      const index = Math.min(source - 1, Math.floor(cell * scale));
      const offset = cell + 1 - (index + 1) / scale;
      const weight = index >= source - 1 || offset <= 0 ? 0 : offset - Math.floor(offset);
      return [{ index, weight: 1 - weight }, { index: Math.min(source - 1, index + 1), weight }];
    }
    const from = cell * scale, to = from + scale, span = Math.min(scale, source - from);
    const last = Math.min(Math.floor(to), source - 1), first = Math.min(Math.ceil(from), last);
    const taps: Tap[] = [];
    if (first - from > TAP_EPSILON) taps.push({ index: first - 1, weight: (first - from) / span });
    for (let index = first; index < last; index++) taps.push({ index, weight: 1 / span });
    if (to - last > TAP_EPSILON) taps.push({ index: last, weight: Math.min(Math.min(to, source) - last, 1) / span });
    return taps;
  });
}

function weightedLine(t: Float64Array, ys: Float64Array, weights: Float64Array, keep: Uint8Array) {
  let sum = 0, sumT = 0, sumY = 0, sumTT = 0, sumTY = 0;
  for (let c = 0; c < t.length; c++) {
    if (!keep[c]) continue;
    const weight = weights[c];
    sum += weight;
    sumT += weight * t[c];
    sumY += weight * ys[c];
    sumTT += weight * t[c] * t[c];
    sumTY += weight * t[c] * ys[c];
  }
  const slope = (sum * sumTY - sumT * sumY) / (sum * sumTT - sumT * sumT);
  return { slope, intercept: (sumY - slope * sumT) / sum };
}

function snapLine(response: Float64Array, columns: number, usable: Uint8Array, t: Float64Array, offset: number, shift: number) {
  const at = (row: number, column: number) => response[row * columns + column];
  const count = (keep: Uint8Array) => keep.reduce((total, kept) => total + kept, 0);
  const line = Float64Array.from(t, (value) => offset + shift * value);
  const ys = new Float64Array(columns), strength = new Float64Array(columns), keep = new Uint8Array(columns);
  for (let pass = 0; pass < 2; pass++) {
    for (let c = 0; c < columns; c++) {
      const center = roundEven(line[c]);
      let best = center - SNAP_ROWS, bestValue = -Infinity;
      for (let row = center - SNAP_ROWS; row <= center + SNAP_ROWS; row++) {
        const value = row >= 1 && row < ROWS - 1 ? at(row, c) : -1;
        if (value > bestValue) {
          bestValue = value;
          best = row;
        }
      }
      best = Math.max(1, Math.min(ROWS - 2, best));
      const peak = at(best, c), lower = at(best - 1, c), upper = at(best + 1, c);
      const curvature = lower - 2 * peak + upper;
      const shiftRows = curvature < -1e-6 ? (0.5 * (lower - upper)) / curvature : 0;
      ys[c] = best + Math.max(-0.5, Math.min(0.5, shiftRows));
      strength[c] = peak;
      keep[c] = usable[c] && peak >= MIN_STRENGTH && peak >= lower && peak >= upper && Math.abs(ys[c] - line[c]) <= SNAP_ROWS ? 1 : 0;
    }
    for (let fit = 0; fit < 2; fit++) {
      if (count(keep) < Math.max(4, MIN_COVERAGE * columns)) return null;
      const { slope, intercept } = weightedLine(t, ys, strength, keep);
      for (let c = 0; c < columns; c++) {
        line[c] = intercept + slope * t[c];
        if (Math.abs(ys[c] - line[c]) > FIT_TOLERANCE) keep[c] = 0;
      }
    }
  }
  const kept = count(keep);
  if (kept < MIN_COVERAGE * columns) return null;
  let total = 0;
  for (let c = 0; c < columns; c++) if (keep[c]) total += strength[c];
  return { ...weightedLine(t, ys, strength, keep), strength: total / kept };
}

function sideCandidates(response: Float64Array, valid: Uint8Array, columns: number, maxShift: number) {
  const usable = new Uint8Array(columns);
  for (let c = 0; c < columns; c++) {
    let rows = 0;
    for (let row = 0; row < ROWS; row++) rows += valid[row * columns + c];
    usable[c] = rows / ROWS > MIN_VALID_ROWS ? 1 : 0;
  }
  const t = Float64Array.from({ length: columns }, (_, c) => (c - (columns - 1) / 2) / ((columns - 1) / 2));
  const shifts = 2 * maxShift + 1;
  const found: { sign: number; intercept: number; slope: number; strength: number }[] = [];
  for (const sign of [1, -1]) {
    const signed = Float64Array.from(response, (value) => sign * value);
    const capped = Float64Array.from(signed, (value) => Math.max(0, Math.min(STRENGTH_CAP, value)));
    const peaks = new Float64Array(capped.length);
    for (let row = 0; row < ROWS; row++) {
      for (let c = 0; c < columns; c++) {
        const value = capped[row * columns + c];
        const above = row > 0 ? capped[(row - 1) * columns + c] : 0, below = row < ROWS - 1 ? capped[(row + 1) * columns + c] : 0;
        if (usable[c] && value >= MIN_STRENGTH && value >= above && value >= below) peaks[row * columns + c] = value;
      }
    }
    const coverage = new Float64Array(shifts * ROWS), strength = new Float64Array(shifts * ROWS);
    for (let k = 0; k < shifts; k++) {
      for (let c = 0; c < columns; c++) {
        const lean = roundEven((k - maxShift) * t[c]);
        for (let row = Math.max(0, -lean); row < Math.min(ROWS, ROWS - lean); row++) {
          const value = peaks[(row + lean) * columns + c];
          if (value <= 0) continue;
          coverage[k * ROWS + row] += 1 / columns;
          strength[k * ROWS + row] += value / columns;
        }
      }
    }
    for (let k = 0; k < shifts; k++) {
      for (let row = 0; row < ROWS; row++) {
        const value = strength[k * ROWS + row];
        if (coverage[k * ROWS + row] < MIN_COVERAGE - 1e-9) continue;
        let highest = true;
        for (let dk = Math.max(0, k - 2); highest && dk <= Math.min(shifts - 1, k + 2); dk++) {
          for (let dr = Math.max(0, row - 2); dr <= Math.min(ROWS - 1, row + 2); dr++) {
            if (strength[dk * ROWS + dr] > value) highest = false;
          }
        }
        if (!highest) continue;
        const fit = snapLine(signed, columns, usable, t, row, k - maxShift);
        if (fit) found.push({ sign, ...fit });
      }
    }
  }
  return found;
}

function sideLines(sample: StripSampler, size: Size, p: Point, q: Point, outward: Point, half: number) {
  const length = Math.hypot(q.x - p.x, q.y - p.y);
  if (length * (1 - 2 * END_TRIM) < 3 * MIN_COLUMNS) return null;
  const d = { x: (q.x - p.x) / length, y: (q.y - p.y) / length };
  const width = roundEven(length * (1 - 2 * END_TRIM)), height = 2 * half + 1;
  const matrix = [d.x, outward.x, p.x + d.x * length * END_TRIM - outward.x * half, d.y, outward.y, p.y + d.y * length * END_TRIM - outward.y * half];
  const columns = Math.max(MIN_COLUMNS, Math.min(MAX_COLUMNS, Math.floor(width / 3)));
  const gradient = sample(matrix, width, height, columns, ROWS);
  const area = width >= columns && height >= ROWS;
  const span = (taps: Tap[]) => {
    const used = taps.filter((tap) => tap.weight > 1 - VALID_COVERAGE);
    return [used[0].index, used[used.length - 1].index];
  };
  const inside = (u: number, v: number) => {
    const x = matrix[0] * u + matrix[1] * v + matrix[2], y = matrix[3] * u + matrix[4] * v + matrix[5];
    return x >= 0 && x <= size.width - 1 && y >= 0 && y <= size.height - 1;
  };
  const across = resizeTaps(width, columns, area).map(span), down = resizeTaps(height, ROWS, area).map(span);
  const response = new Float64Array(ROWS * columns), valid = new Uint8Array(ROWS * columns);
  for (let row = 0; row < ROWS; row++) {
    for (let c = 0; c < columns; c++) {
      const cell = row * columns + c;
      if (!across[c].every((u) => down[row].every((v) => inside(u, v)))) continue;
      const r = gradient[cell * 3], g = gradient[cell * 3 + 1], b = gradient[cell * 3 + 2];
      valid[cell] = 1;
      response[cell] = Math.sign(r + g + b) * Math.hypot(r, g, b);
    }
  }
  const rowSize = height / ROWS;
  const halfSpan = (width * (1 - 1 / columns)) / 2;
  const candidates: Candidate[] = [];
  for (const { sign, intercept, slope, strength } of sideCandidates(response, valid, columns, Math.ceil((Math.tan(MAX_ANGLE) * halfSpan) / rowSize))) {
    const mid = (intercept + 0.5) * rowSize - 0.5 - half, tilt = slope * rowSize;
    if (Math.abs(Math.atan2(tilt, halfSpan)) > MAX_ANGLE || Math.abs(mid) + Math.abs(tilt) > MAX_OFFSET * half) continue;
    candidates.push({ sign, mid, tilt, strength });
  }
  return { candidates, halfSpan, d };
}

function pick(candidates: Candidate[], half: number) {
  const unit = half / BAND;
  const outermost = (list: Candidate[]) => list.reduce((best, candidate) => (candidate.mid > best.mid ? candidate : best));
  let core = candidates.filter((candidate) => Math.abs(candidate.mid) <= CORE * unit);
  if (!core.length) return null;
  const floor = RELATIVE_STRENGTH * Math.max(...core.map((candidate) => candidate.strength));
  core = core.filter((candidate) => candidate.strength >= floor);
  const lighterInside = core.filter((candidate) => candidate.sign < 0);
  const best = outermost(lighterInside.length ? lighterInside : core);
  const nested = candidates.filter((candidate) => best.mid - candidate.mid >= NESTED_MIN * unit && best.mid - candidate.mid <= NESTED_MAX * unit && candidate.mid >= -CORE * unit && candidate.strength >= NESTED_STRENGTH);
  return nested.length ? outermost(nested) : best;
}

function intersect(a0: Point, a1: Point, b0: Point, b1: Point): Point | null {
  const da = { x: a1.x - a0.x, y: a1.y - a0.y }, db = { x: b1.x - b0.x, y: b1.y - b0.y };
  const det = da.x * db.y - da.y * db.x;
  if (Math.abs(det) < 1e-6 * Math.hypot(da.x, da.y) * Math.hypot(db.x, db.y) + 1e-12) return null;
  const t = ((b0.x - a0.x) * db.y - (b0.y - a0.y) * db.x) / det;
  return { x: a0.x + t * da.x, y: a0.y + t * da.y };
}

export function refineQuad(quad: Quad, size: Size, sample: StripSampler): { quad: Quad; refined: boolean[] } {
  const diagonal = (Math.hypot(quad[2].x - quad[0].x, quad[2].y - quad[0].y) + Math.hypot(quad[3].x - quad[1].x, quad[3].y - quad[1].y)) / 2;
  const half = roundEven(BAND * diagonal);
  const refined = [false, false, false, false];
  if (half < MIN_HALF) return { quad, refined };
  const center = { x: (quad[0].x + quad[1].x + quad[2].x + quad[3].x) / 4, y: (quad[0].y + quad[1].y + quad[2].y + quad[3].y) / 4 };
  const lines = quad.map((p, k) => {
    const q = quad[(k + 1) % 4];
    const length = Math.max(Math.hypot(q.x - p.x, q.y - p.y), 1e-6);
    const middle = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    const turn = ((q.y - p.y) / length) * (middle.x - center.x) - ((q.x - p.x) / length) * (middle.y - center.y) < 0 ? -1 : 1;
    const outward = { x: (turn * (q.y - p.y)) / length, y: (-turn * (q.x - p.x)) / length };
    const side = sideLines(sample, size, p, q, outward, half);
    const best = side && pick(side.candidates, half);
    if (!side || !best) return [p, q];
    refined[k] = true;
    const { d, halfSpan } = side;
    return [
      { x: middle.x - d.x * halfSpan + outward.x * (best.mid - best.tilt), y: middle.y - d.y * halfSpan + outward.y * (best.mid - best.tilt) },
      { x: middle.x + d.x * halfSpan + outward.x * (best.mid + best.tilt), y: middle.y + d.y * halfSpan + outward.y * (best.mid + best.tilt) }
    ];
  });
  const corners = quad.map((corner, k) => {
    const previous = (k + 3) % 4;
    if (!refined[k] && !refined[previous]) return corner;
    const moved = intersect(lines[previous][0], lines[previous][1], lines[k][0], lines[k][1]);
    return moved && Math.hypot(moved.x - corner.x, moved.y - corner.y) <= MAX_CORNER_MOVE * half ? moved : corner;
  });
  return { quad: corners as Quad, refined };
}
