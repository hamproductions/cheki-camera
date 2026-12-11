import { applyHomography, convexHull, dist, homography, isConvexQuad, lineIntersection, maxAngleDeviation, orderQuad, Point, polygonArea, Quad, quadSides, reduceToQuad } from "./geometry";
import { findLineQuads } from "./lineQuad";
import { matchProfile, PRINT_PROFILES, PrintProfile } from "./profiles";
import { downscale, RGBAImage } from "./raster";

type Evidence = { w: number; h: number; gx: Float32Array; gy: Float32Array; edges: Uint8Array; white: Uint8Array; whiteness: Float32Array };
export type ContourCandidate = { quad: Quad; confidence: number; aspect: number; edge: number; frame: number; score: number };

function morph(src: Uint8Array, w: number, h: number, r: number, erode = false): Uint8Array {
  const pass = (input: Uint8Array, horizontal: boolean) => {
    const out = new Uint8Array(input.length);
    const length = horizontal ? w : h;
    const lines = horizontal ? h : w;
    const prefix = new Int32Array(length + 1);
    for (let l = 0; l < lines; l++) {
      prefix[0] = 0;
      for (let i = 0; i < length; i++) prefix[i + 1] = prefix[i] + input[horizontal ? l * w + i : i * w + l];
      for (let i = 0; i < length; i++) {
        const count = prefix[Math.min(length, i + r + 1)] - prefix[Math.max(0, i - r)];
        out[horizontal ? l * w + i : i * w + l] = erode ? +(count === 2 * r + 1) : +(count > 0);
      }
    }
    return out;
  };
  return pass(pass(src, true), false);
}

function evidence(img: RGBAImage): Evidence {
  const { width: w, height: h, data } = img;
  const gray = new Float32Array(w * h);
  const white = new Uint8Array(w * h);
  const whiteness = new Float32Array(w * h);
  for (let i = 0; i < gray.length; i++) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    const max = Math.max(r, g, b);
    const saturation = max ? (max - Math.min(r, g, b)) * 255 / max : 255;
    whiteness[i] = Math.max(0, Math.min(1, (130 - saturation) / 100)) * Math.min(1, max / 150);
    white[i] = +(max >= 110 && (max - Math.min(r, g, b)) * 255 <= max * 110);
  }
  const kernel = [1, 4, 6, 4, 1];
  const blur = (input: Float32Array, horizontal: boolean) => {
    const out = new Float32Array(input.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let k = -2; k <= 2; k++) {
        const xx = horizontal ? Math.max(0, Math.min(w - 1, x + k)) : x;
        const yy = horizontal ? y : Math.max(0, Math.min(h - 1, y + k));
        sum += input[yy * w + xx] * kernel[k + 2];
      }
      out[y * w + x] = sum / 16;
    }
    return out;
  };
  const smooth = blur(blur(gray, true), false);
  const histogram = new Int32Array(256);
  for (const v of smooth) histogram[Math.round(v)]++;
  let count = 0, median = 0;
  for (; median < 255; median++) {
    count += histogram[median];
    if (count >= gray.length / 2) break;
  }
  const lo = Math.max(10, median * 0.66 * 0.6), hi = Math.max(30, median * 1.33 * 0.6);
  const gx = new Float32Array(gray.length), gy = new Float32Array(gray.length), mag = new Float32Array(gray.length);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    gx[i] = smooth[i - w + 1] + 2 * smooth[i + 1] + smooth[i + w + 1] - smooth[i - w - 1] - 2 * smooth[i - 1] - smooth[i + w - 1];
    gy[i] = smooth[i + w - 1] + 2 * smooth[i + w] + smooth[i + w + 1] - smooth[i - w - 1] - 2 * smooth[i - w] - smooth[i - w + 1];
    mag[i] = Math.hypot(gx[i], gy[i]);
  }
  const weak = new Uint8Array(gray.length), edges = new Uint8Array(gray.length), stack: number[] = [];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const angle = (Math.atan2(gy[i], gx[i]) * 180 / Math.PI + 180) % 180;
    const step = angle < 22.5 || angle >= 157.5 ? 1 : angle < 67.5 ? w + 1 : angle < 112.5 ? w : w - 1;
    if (mag[i] < lo || mag[i] < mag[i - step] || mag[i] < mag[i + step]) continue;
    weak[i] = 1;
    if (mag[i] >= hi) { edges[i] = 1; stack.push(i); }
  }
  while (stack.length) {
    const i = stack.pop()!;
    for (const d of [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1]) {
      const j = i + d;
      if (j >= 0 && j < weak.length && weak[j] && !edges[j]) { edges[j] = 1; stack.push(j); }
    }
  }
  return { w, h, gx, gy, white, whiteness, edges: morph(edges, w, h, 1) };
}

function componentHulls(mask: Uint8Array, w: number, h: number, value: number): Point[][] {
  const seen = new Uint8Array(mask.length), stack: number[] = [];
  const found: { hull: Point[]; area: number }[] = [];
  for (let i = 0; i < mask.length; i++) {
    if (seen[i] || mask[i] !== value) continue;
    seen[i] = 1; stack.push(i);
    let size = 0;
    const boundary: Point[] = [];
    while (stack.length) {
      const p = stack.pop()!, x = p % w, y = Math.floor(p / w);
      size++;
      let edge = false;
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) { edge = true; continue; }
        const j = yy * w + xx;
        if (mask[j] !== value) edge = true;
        else if (!seen[j]) { seen[j] = 1; stack.push(j); }
      }
      if (edge) boundary.push({ x, y });
    }
    if (size < w * h * 0.003 || boundary.length < 4) continue;
    const hull = convexHull(boundary), area = polygonArea(hull);
    if (area >= w * h * 0.015 && area < w * h * 0.97) found.push({ hull, area });
  }
  return found.sort((a, b) => b.area - a.area).slice(0, 40).map((c) => c.hull);
}

function simplifyHull(hull: Point[], tolerance: number): Point[] {
  const simplify = (points: Point[]): Point[] => {
    if (points.length < 3) return points;
    const a = points[0], b = points[points.length - 1], length = dist(a, b) || 1;
    let best = tolerance, split = -1;
    for (let i = 1; i < points.length - 1; i++) {
      const distance = Math.abs((points[i].x - a.x) * (b.y - a.y) - (points[i].y - a.y) * (b.x - a.x)) / length;
      if (distance > best) { best = distance; split = i; }
    }
    if (split < 0) return [a, b];
    return [...simplify(points.slice(0, split + 1)).slice(0, -1), ...simplify(points.slice(split))];
  };
  let opposite = 1;
  for (let i = 2; i < hull.length; i++) if (dist(hull[0], hull[i]) > dist(hull[0], hull[opposite])) opposite = i;
  return [...simplify(hull.slice(0, opposite + 1)).slice(0, -1), ...simplify([...hull.slice(opposite), hull[0]]).slice(0, -1)];
}

function minRect(hull: Point[]): Quad {
  let best: Quad = orderQuad(hull.slice(0, 4)), area = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length], length = dist(a, b);
    const dx = (b.x - a.x) / length, dy = (b.y - a.y) / length;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of hull) {
      const x = p.x * dx + p.y * dy, y = -p.x * dy + p.y * dx;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    if ((x1 - x0) * (y1 - y0) >= area) continue;
    area = (x1 - x0) * (y1 - y0);
    best = orderQuad([[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => ({ x: x * dx - y * dy, y: x * dy + y * dx })));
  }
  return best;
}

function shape(quad: Quad) {
  const s = quadSides(quad), w = (s.top + s.bottom) / 2, h = (s.left + s.right) / 2;
  return { w, h, aspect: Math.max(w, h) / Math.max(1, Math.min(w, h)) };
}

function refine(quad: Quad, e: Evidence): Quad {
  let current = quad;
  for (let pass = 0; pass < 2; pass++) {
    const size = shape(current), range = Math.max(3, Math.round(Math.min(size.w, size.h) * 0.09 * (pass ? 0.5 : 1)));
    const step = Math.max(1, Math.round(range / 8));
    const lines: { p: Point; d: Point }[] = [];
    for (let side = 0; side < 4; side++) {
      const a = current[side], b = current[(side + 1) % 4], length = dist(a, b);
      const nx = -(b.y - a.y) / length, ny = (b.x - a.x) / length;
      let best = -1, start = 0, end = 0;
      const shifts: { sa: number; sb: number; score: number }[] = [];
      for (let sa = -range; sa <= range; sa += step) for (let sb = -range; sb <= range; sb += step) {
        let score = 0;
        for (let k = 0; k < 40; k++) {
          const t = 0.05 + 0.9 * k / 39, shift = sa + (sb - sa) * t;
          const x = Math.round(a.x + (b.x - a.x) * t + nx * shift), y = Math.round(a.y + (b.y - a.y) * t + ny * shift);
          if (x < 1 || y < 1 || x >= e.w - 1 || y >= e.h - 1) continue;
          const i = y * e.w + x;
          const offset = Math.max(2, Math.min(4, length * 0.02));
          const ix = Math.max(0, Math.min(e.w - 1, Math.round(x + nx * offset)));
          const iy = Math.max(0, Math.min(e.h - 1, Math.round(y + ny * offset)));
          const ox = Math.max(0, Math.min(e.w - 1, Math.round(x - nx * offset)));
          const oy = Math.max(0, Math.min(e.h - 1, Math.round(y - ny * offset)));
          const transition = e.whiteness[iy * e.w + ix] - e.whiteness[oy * e.w + ox];
          const outward = 0.05 + 0.95 * Math.max(0, Math.min(1, (transition + 0.05) / 0.3));
          score += Math.min(40, Math.abs(e.gx[i] * nx + e.gy[i] * ny)) * outward;
        }
        score /= 1600;
        shifts.push({ sa, sb, score });
        if (score > best + 0.001 || (score >= best - 0.001 && Math.abs(sa) + Math.abs(sb) < Math.abs(start) + Math.abs(end))) {
          best = score; start = sa; end = sb;
        }
      }
      const outer = shifts.filter((s) => s.score >= best * 0.95).sort((a, b) => a.sa + a.sb - b.sa - b.sb)[0];
      if (outer) { start = outer.sa; end = outer.sb; }
      lines.push({ p: { x: a.x + nx * start, y: a.y + ny * start }, d: { x: b.x + nx * end - a.x - nx * start, y: b.y + ny * end - a.y - ny * start } });
    }
    const points = lines.map((line, i) => lineIntersection(lines[(i + 3) % 4], line));
    if (points.some((p) => !p || p.x < -e.w * 0.05 || p.y < -e.h * 0.05 || p.x >= e.w * 1.05 || p.y >= e.h * 1.05)) return current;
    const next = points as Quad;
    if (!isConvexQuad(next)) return current;
    current = next;
  }
  return current;
}

function margins(profile: PrintProfile) {
  const left = (profile.width - profile.photo.width) / 2;
  return { left, top: 5, right: left, bottom: profile.height - profile.photo.height - 5 };
}

function expandInner(quad: Quad, profile: PrintProfile, turns: number): Quad | null {
  const rotated = [0, 1, 2, 3].map((i) => quad[(i + turns) % 4]);
  const m = margins(profile);
  const transform = homography([{ x: m.left, y: m.top }, { x: m.left + profile.photo.width, y: m.top }, { x: m.left + profile.photo.width, y: m.top + profile.photo.height }, { x: m.left, y: m.top + profile.photo.height }], rotated);
  return transform ? orderQuad([{ x: 0, y: 0 }, { x: profile.width, y: 0 }, { x: profile.width, y: profile.height }, { x: 0, y: profile.height }].map((p) => applyHomography(transform, p))) : null;
}

function score(quad: Quad, e: Evidence): ContourCandidate | null {
  const area = polygonArea(quad) / (e.w * e.h), dimensions = shape(quad), skew = maxAngleDeviation(quad);
  if (!isConvexQuad(quad) || area < 0.02 || area > 0.97 || skew >= 30) return null;
  const { profile, error } = matchProfile(dimensions.aspect);
  if (error > 0.2) return null;
  const support = quad.map((a, side) => {
    const b = quad[(side + 1) % 4], length = dist(a, b), nx = -(b.y - a.y) / length, ny = (b.x - a.x) / length;
    let hits = 0;
    for (let k = 0; k < 30; k++) {
      const t = 0.1 + 0.8 * k / 29;
      let strength = 0;
      for (let offset = -2; offset <= 2; offset++) {
        const x = Math.round(a.x + (b.x - a.x) * t + nx * offset), y = Math.round(a.y + (b.y - a.y) * t + ny * offset);
        if (x < 1 || y < 1 || x >= e.w - 1 || y >= e.h - 1) continue;
        const i = y * e.w + x;
        const projected = Math.abs(e.gx[i] * nx + e.gy[i] * ny);
        if (projected >= 0.9 * Math.hypot(e.gx[i], e.gy[i])) strength = Math.max(strength, projected);
      }
      if (strength > 14) hits++;
    }
    return hits / 30;
  });
  const edge = 0.5 * support.reduce((a, b) => a + b, 0) / 4 + 0.5 * support.slice().sort((a, b) => a - b)[1];
  let frame = 0;
  for (let turns = 0; turns < 4; turns++) {
    const q = [0, 1, 2, 3].map((i) => quad[(i + turns) % 4]);
    const at = (u: number, v: number) => {
      const x = Math.round((q[0].x * (1 - u) + q[1].x * u) * (1 - v) + (q[3].x * (1 - u) + q[2].x * u) * v);
      const y = Math.round((q[0].y * (1 - u) + q[1].y * u) * (1 - v) + (q[3].y * (1 - u) + q[2].y * u) * v);
      if (x < 0 || y < 0 || x >= e.w || y >= e.h) return 0;
      const index = y * e.w + x;
      return e.whiteness[index];
    };
    const m = margins(profile);
    let border = 0, interior = 0;
    for (let k = 0; k < 12; k++) {
      const t = 0.2 + 0.6 * k / 11;
      const samples = [at(m.left / 2 / profile.width, t), at(1 - m.right / 2 / profile.width, t), at(t, m.top / 2 / profile.height), at(t, 1 - m.bottom / 2 / profile.height)];
      border += samples.reduce((sum, v) => sum + v, 0);
    }
    for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) interior += 1 - at((m.left + profile.photo.width * (0.2 + 0.6 * x / 5)) / profile.width, (m.top + profile.photo.height * (0.2 + 0.6 * y / 5)) / profile.height);
    frame = Math.max(frame, 0.5 * border / 48 + 0.5 * interior / 36);
  }
  const aspectScore = Math.exp(-Math.pow(Math.log(1 + error) / 0.11, 2));
  const geometry = (0.9 + 0.1 * aspectScore) * (0.9 + 0.1 * Math.sqrt(1 - skew / 30));
  const raw = edge * frame * geometry;
  const confidence = Math.min(1, (0.55 * edge + 0.45 * frame) * geometry);
  return { quad, confidence, aspect: dimensions.aspect, edge, frame, score: raw };
}

export function findContourQuads(source: RGBAImage, limit = 5): ContourCandidate[] {
  const { image, scale } = downscale(source, 800), e = evidence(image);
  const closed = morph(morph(e.white, e.w, e.h, 3), e.w, e.h, 3, true);
  const white = morph(morph(closed, e.w, e.h, 3, true), e.w, e.h, 3);
  const hulls = [...componentHulls(e.edges, e.w, e.h, 0), ...componentHulls(e.edges, e.w, e.h, 1), ...componentHulls(white, e.w, e.h, 1)];
  const quads: Quad[] = findLineQuads(image, 120).map((c) => c.quad);
  for (const hull of hulls) {
    const reduced = reduceToQuad(hull);
    if (reduced) quads.push(orderQuad(reduced));
    quads.push(minRect(hull));
    const perimeter = hull.reduce((sum, p, i) => sum + dist(p, hull[(i + 1) % hull.length]), 0);
    for (const fraction of [0.02, 0.03, 0.04, 0.05]) {
      const simplified = simplifyHull(hull, perimeter * fraction);
      if (simplified.length === 4) { quads.push(orderQuad(simplified)); break; }
    }
  }
  for (const quad of quads.slice()) {
    const { aspect } = shape(quad);
    if (maxAngleDeviation(quad) > 20) continue;
    for (const profile of PRINT_PROFILES) {
      const innerAspect = Math.max(profile.photo.width, profile.photo.height) / Math.min(profile.photo.width, profile.photo.height);
      if (Math.abs(Math.log(aspect / innerAspect)) > 0.4) continue;
      for (let turns = 0; turns < 4; turns++) {
        const expanded = expandInner(quad, profile, turns);
        if (expanded) quads.push(expanded);
      }
    }
  }
  const ranked = quads.filter((q) => isConvexQuad(q) && q.every((p) => p.x >= -e.w * 0.05 && p.y >= -e.h * 0.05 && p.x < e.w * 1.05 && p.y < e.h * 1.05)).map((quad) => {
    const { aspect } = shape(quad), { error } = matchProfile(aspect);
    return { quad, rank: Math.exp(-Math.pow(error / 0.3, 2)) * Math.max(0, 1 - maxAngleDeviation(quad) / 45) };
  }).sort((a, b) => b.rank - a.rank).slice(0, 200);
  const found: ContourCandidate[] = [];
  for (const { quad } of ranked) {
    const original = score(quad, e);
    if (original) found.push(original);
    const candidate = score(refine(quad, e), e);
    if (candidate) found.push(candidate);
  }
  return found.sort((a, b) => b.score - a.score).slice(0, limit).map((c) => ({ ...c, quad: c.quad.map((p) => ({ x: p.x / scale, y: p.y / scale })) as Quad }));
}

export function findPhotoQuads(source: RGBAImage, ratio?: number): Quad[] {
  const { image, scale } = downscale(source, 800), e = evidence(image);
  const hulls = [...componentHulls(e.edges, e.w, e.h, 0), ...componentHulls(e.edges, e.w, e.h, 1)];
  return hulls.map((hull) => {
    const reduced = reduceToQuad(hull);
    return reduced ? orderQuad(reduced) : minRect(hull);
  }).filter((quad) => isConvexQuad(quad) && maxAngleDeviation(quad) < 40)
    .map((quad) => ({ quad, score: polygonArea(quad) * (ratio ? Math.exp(-Math.pow(Math.log(shape(quad).aspect / ratio) / .35, 2)) : 1) }))
    .sort((a, b) => b.score - a.score).slice(0, 5)
    .map(({ quad }) => quad.map((p) => ({ x: p.x / scale, y: p.y / scale })) as Quad);
}
