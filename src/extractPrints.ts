import { Quad, polygonArea } from "./imaging/geometry";
import { quadOverlap } from "./imaging/quadOverlap";
import { queue } from "./queue";
import { store } from "./store";
import { analysisKey, BLANK, Photo } from "./types";

function valid(quad: Quad) {
  if (quad.some((point) => !Number.isFinite(point.x) || !Number.isFinite(point.y)) || polygonArea(quad) < 4) return false;
  const turns = quad.map((a, i) => {
    const b = quad[(i + 1) % 4], c = quad[(i + 2) % 4];
    return Math.sign((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x));
  });
  return turns.every((turn) => turn !== 0 && turn === turns[0]);
}

const print = (photo: Photo, quad: Quad, id: string, createdAt: number): Photo => ({
  ...photo,
  id,
  createdAt,
  settings: { ...photo.settings, quad },
  formatChosen: true,
  extracted: true,
  thumb: BLANK,
  plain: null,
  output: null,
  photoWindow: null,
  signature: null,
  geometry: undefined,
  censor: photo.censor && { ...photo.censor, geometry: photo.censor.geometry ?? photo.geometry },
  censorReview: !!photo.censor || !!photo.censorReview,
  renderedKey: "",
  error: ""
});

export async function extractPrints(id: string, picked?: Quad[]) {
  let count = 0;
  await store.expand(id, (photo) => {
    if (photo.extracted) throw new Error("These prints have already been extracted.");
    const analysis = photo.analyses[analysisKey(photo.settings)];
    const candidates = picked ?? analysis?.candidates ?? [];
    if (photo.settings.format === "free" || candidates.length < 2) throw new Error("Detect at least two separate prints first.");
    if (!candidates.every(valid)) throw new Error("Check the detected corners before extracting these prints.");
    const selected = photo.settings.quad ?? analysis?.quad ?? candidates[0];
    const match = candidates.reduce((best, quad, index) => quadOverlap(quad, selected) > quadOverlap(candidates[best], selected) ? index : best, 0);
    const matched = quadOverlap(candidates[match], selected) >= 0.8;
    const kept = matched ? match : picked ? 0 : -1;
    const head = picked && !matched ? print(photo, candidates[0], photo.id, photo.createdAt) : { ...photo, extracted: true };
    const others = candidates.filter((_, index) => index !== kept);
    count = others.length + 1;
    return [head, ...others.map((quad, index) => print(photo, quad, crypto.randomUUID(), photo.createdAt + index + 1))];
  });
  queue.run();
  return count;
}
