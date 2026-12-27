import type { Quad } from "./geometry";
import { PRINT_PROFILES, PrintKind } from "./profiles";
import { RGBAImage } from "./raster";

export type Rect = { x: number; y: number; w: number; h: number };

export const rectQuad = ({ x, y, w, h }: Rect): Quad => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];

export type InnerPhoto = {
  rect: Rect;
  quad?: Quad;
  bow?: number[];
  source: "detected" | "profile" | "model";
};

function median(a: number[]) {
  const s = a.slice().sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
}

/** Colour of the print frame, sampled from the outer band of a rectified print. */
function frameColour(img: RGBAImage): [number, number, number] {
  const band = Math.max(2, Math.round(Math.min(img.width, img.height) * 0.02));
  const inset = Math.max(1, Math.round(Math.min(img.width, img.height) * 0.01));
  const ch: number[][] = [[], [], []];
  for (let y = inset; y < img.height - inset; y++) {
    for (let x = inset; x < img.width - inset; x++) {
      if (x < inset + band || y < inset + band || x >= img.width - inset - band || y >= img.height - inset - band) {
        const i = (y * img.width + x) * 4;
        for (let c = 0; c < 3; c++) ch[c].push(img.data[i + c]);
      }
    }
  }
  return [median(ch[0]), median(ch[1]), median(ch[2])];
}

export const scaleInner = ({ rect, quad, bow, source }: InnerPhoto, kx: number, ky: number): InnerPhoto => ({
  source,
  rect: { x: rect.x * kx, y: rect.y * ky, w: rect.w * kx, h: rect.h * ky },
  quad: quad?.map((p) => ({ x: p.x * kx, y: p.y * ky })) as InnerPhoto["quad"],
  bow: bow?.map((value, side) => value * (side % 2 ? kx : ky))
});

/** White margin above the photo, measured on the owner's mini prints: 7.4 mm median over 207 crops, 7.5 mm on 36 hand-labelled ones. */
export const TOP_MARGIN_MM = 7.4;

/** Expected photo window inside an upright print. */
export function profilePhotoRect(kind: PrintKind, w: number, h: number): Rect | null {
  const p = PRINT_PROFILES.find((x) => x.kind === kind);
  if (!p) return null;
  const sideMargin = (p.width - p.photo.width) / 2 / p.width;
  const topMargin = TOP_MARGIN_MM / p.height;
  return {
    x: sideMargin * w,
    y: topMargin * h,
    w: (p.photo.width / p.width) * w,
    h: (p.photo.height / p.height) * h
  };
}

/**
 * Finds the exposed photo window within a rectified print by locating where the
 * white frame ends on each side. Falls back to the film profile when the
 * result is implausible.
 */
export function detectInnerPhoto(print: RGBAImage, kind: PrintKind): InnerPhoto | null {
  const { width: w, height: h } = print;
  const prior = profilePhotoRect(kind, w, h);
  if (prior) {
    const edge = (vertical: boolean, inward: number, from: number, to: number, alongFrom: number, alongTo: number) => {
      const length = vertical ? w : h;
      const gap = Math.max(1, Math.round(length * .004));
      let best = { position: 0, score: 0 };
      for (let p = Math.max(gap, Math.floor(from)); p < Math.min(length - gap, to); p++) {
        const differences: number[] = [];
        for (let a = Math.floor(alongFrom); a < alongTo; a += 2) {
          const before = vertical ? (a * w + p - gap) * 4 : ((p - gap) * w + a) * 4;
          const after = vertical ? (a * w + p + gap) * 4 : ((p + gap) * w + a) * 4;
          const dr = print.data[before] - print.data[after];
          const dg = print.data[before + 1] - print.data[after + 1];
          const db = print.data[before + 2] - print.data[after + 2];
          const darkening = inward * (.299 * dr + .587 * dg + .114 * db);
          differences.push(Math.hypot(dr, dg, db) * (darkening > 0 ? 1 : .15));
        }
        differences.sort((a, b) => a - b);
        const middle = differences.slice(Math.floor(differences.length * .2), Math.ceil(differences.length * .7));
        const score = middle.reduce((sum, value) => sum + value, 0) / Math.max(1, middle.length);
        if (score > best.score) best = { position: p, score };
      }
      return best;
    };
    const left = edge(true, 1, w * .025, w * .16, h * .18, h * .65);
    const right = edge(true, -1, w * .84, w * .975, h * .18, h * .65);
    const top = edge(false, 1, h * .025, h * .18, w * .18, w * .82);
    const bottom = edge(false, -1, h * .65, h * .93, w * .18, w * .82);
    if ([left, right, top, bottom].every((side) => side.score >= 12)) {
      return { rect: { x: left.position, y: top.position, w: right.position - left.position, h: bottom.position - top.position }, source: "detected" };
    }
    return { rect: prior, source: "profile" };
  }
  const fc = frameColour(print);
  const nonFrame = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const dr = print.data[i * 4] - fc[0];
    const dg = print.data[i * 4 + 1] - fc[1];
    const db = print.data[i * 4 + 2] - fc[2];
    nonFrame[i] = dr * dr + dg * dg + db * db > 42 * 42 ? 1 : 0;
  }

  const x0 = Math.floor(w * 0.2);
  const x1 = Math.ceil(w * 0.8);
  const y0 = Math.floor(h * 0.2);
  const y1 = Math.ceil(h * 0.8);
  const rows = Array.from({ length: h }, (_, y) => {
    let n = 0;
    for (let x = x0; x < x1; x++) n += nonFrame[y * w + x];
    return n / (x1 - x0);
  });
  const cols = Array.from({ length: w }, (_, x) => {
    let n = 0;
    for (let y = y0; y < y1; y++) n += nonFrame[y * w + x];
    return n / (y1 - y0);
  });
  const longestRun = (v: number[]) => {
    let best: [number, number] | null = null;
    let start = -1;
    for (let i = 0; i <= v.length; i++) {
      const on = i < v.length && v[i] > 0.45;
      if (on && start < 0) start = i;
      if (!on && start >= 0) {
        if (!best || i - start > best[1] - best[0]) best = [start, i];
        start = -1;
      }
    }
    return best;
  };
  const yr = longestRun(rows);
  const xr = longestRun(cols);
  if (
    yr && xr &&
    xr[1] - xr[0] > w * 0.55 && xr[1] - xr[0] < w * 0.97 &&
    yr[1] - yr[0] > h * 0.35 && yr[1] - yr[0] < h * 0.95 &&
    xr[0] > w * 0.01 && w - xr[1] > w * 0.01 && yr[0] > h * 0.01 && h - yr[1] > h * 0.01
  ) {
    const det = { x0: xr[0], y0: yr[0], x1: xr[1], y1: yr[1] };
    const prior = profilePhotoRect(kind, w, h);
    if (!prior) {
      return { rect: { x: det.x0, y: det.y0, w: det.x1 - det.x0, h: det.y1 - det.y0 }, source: "detected" };
    }
    // Film geometry is rigid: a detected edge far from where the film puts it is
    // almost always bright photo content merging into the frame, so keep the prior there.
    const tolX = w * 0.012;
    const tolY = h * 0.012;
    const pick = (d: number, p: number, tol: number) => (Math.abs(d - p) <= tol ? d : p);
    const x0n = pick(det.x0, prior.x, tolX);
    const x1n = pick(det.x1, prior.x + prior.w, tolX);
    const y0n = pick(det.y0, prior.y, tolY);
    const y1n = pick(det.y1, prior.y + prior.h, tolY);
    const usedDetected = x0n === det.x0 || x1n === det.x1 || y0n === det.y0 || y1n === det.y1;
    return {
      rect: { x: x0n, y: y0n, w: x1n - x0n, h: y1n - y0n },
      source: usedDetected ? "detected" : "profile"
    };
  }
  const fallback = profilePhotoRect(kind, w, h);
  return fallback ? { rect: fallback, source: "profile" } : null;
}

/**
 * Clockwise quarter turns that put the thick margin of the print at the
 * bottom, or 0 when margins don't clearly disagree.
 */
export function uprightTurns(inner: Rect, w: number, h: number): number {
  const m = {
    top: inner.y,
    bottom: h - (inner.y + inner.h),
    left: inner.x,
    right: w - (inner.x + inner.w)
  };
  const entries = Object.entries(m) as [keyof typeof m, number][];
  entries.sort((a, b) => b[1] - a[1]);
  if (entries[0][1] < entries[1][1] * 1.35) return 0;
  // Clockwise turn moves: top→right, right→bottom, bottom→left, left→top.
  switch (entries[0][0]) {
    case "bottom":
      return 0;
    case "top":
      return 2;
    case "right":
      return 1;
    default:
      return 3;
  }
}

function profileScore(r: RGBAImage, kind: PrintKind, fc: [number, number, number]): number {
  const win = profilePhotoRect(kind, r.width, r.height);
  if (!win) return -Infinity;
  let inside = 0;
  let nIn = 0;
  let outside = 0;
  let nOut = 0;
  for (let y = 0; y < r.height; y++) {
    for (let x = 0; x < r.width; x++) {
      const i = (y * r.width + x) * 4;
      const dr = r.data[i] - fc[0];
      const dg = r.data[i + 1] - fc[1];
      const db = r.data[i + 2] - fc[2];
      const nf = dr * dr + dg * dg + db * db > 42 * 42 ? 1 : 0;
      const inWin = x >= win.x && x < win.x + win.w && y >= win.y && y < win.y + win.h;
      const nearEdge = x < r.width * 0.01 || y < r.height * 0.01 || x > r.width * 0.99 || y > r.height * 0.99;
      if (inWin) {
        inside += nf;
        nIn++;
      } else if (!nearEdge) {
        outside += nf;
        nOut++;
      }
    }
  }
  return inside / Math.max(1, nIn) - outside / Math.max(1, nOut);
}

/**
 * Picks the quarter-turn count that best lines a rectified print up with the
 * film profile (photo window inside, plain frame outside). Works from a
 * thumbnail so it stays cheap on full-size prints.
 */
export function profileTurns(print: RGBAImage, kind: PrintKind, downscaleFn: (i: RGBAImage, m: number) => RGBAImage, rotate: (i: RGBAImage, t: number) => RGBAImage): number {
  const p = PRINT_PROFILES.find((x) => x.kind === kind);
  if (!p) return 0;
  const thumb = downscaleFn(print, 160);
  const fc = frameColour(thumb);
  const portrait = p.height >= p.width;
  const candidates = (thumb.height >= thumb.width) === portrait ? [0, 2] : [1, 3];
  let best = candidates[0];
  let bestScore = -Infinity;
  for (const t of candidates) {
    const score = profileScore(rotate(thumb, t), kind, fc);
    if (score > bestScore) { bestScore = score; best = t; }
  }
  return best;
}

export function inferPrintProfile(print: RGBAImage, rotate: (i: RGBAImage, t: number) => RGBAImage, preferredKind?: PrintKind) {
  const fc = frameColour(print);
  let best = { kind: "unknown" as PrintKind, turns: 0, score: -Infinity };
  for (const profile of PRINT_PROFILES) for (let turns = 0; turns < 4; turns++) {
    const rotated = rotate(print, turns);
    if ((rotated.height >= rotated.width) !== (profile.height >= profile.width)) continue;
    if (preferredKind && profile.kind !== preferredKind) continue;
    const score = profileScore(rotated, profile.kind, fc);
    if (score > best.score) best = { kind: profile.kind, turns, score };
  }
  return best;
}
