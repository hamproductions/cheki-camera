import { refineBromides } from "./outerSnap";
import { fromHalf, fullImageQuad, Letterbox, letterbox, MIN_CONFIDENCE, ModelOutput, packLetterbox, POSE_SIZE } from "./chekiModel";
import { runChekiModel } from "./chekiRuntime";
import { resizeCard } from "./chekiVision";
import { dist, isConvexQuad, polygonArea, Quad } from "./geometry";
import { ontoPaper } from "./paperSides";
import { quadContains, quadOverlap } from "./quadOverlap";
import { RGBAImage } from "./raster";

export type BromideDetection = { quad: Quad; confidence: number };
/** `films` are the prints the model takes for instax. */
export type FoundPrints = { bromides: BromideDetection[]; films: BromideDetection[] };
type Size = { width: number; height: number };

const ROWS = 18;
const BROMIDE_ROW = 4;
const CHEKI_ROW = 5;
const CORNER_ROW = 6;
const NMS_IOU = 0.5;
const TINY_AREA = 0.06;
const CONTAINER_RATIO = 3;
/** On the owner's 70 tight Bromide crops the detection reaches within 0.15 of every edge and covers 0.77 or more; in camera photos it covers at most 0.39. */
const TIGHT = { gap: 0.16, area: 0.7 };

const coverage = (quad: Quad, size: Size) => polygonArea(quad) / (size.width * size.height);

export const isTinyPrint = (quad: Quad, size: Size) => coverage(quad, size) < TINY_AREA;

const nests = (outer: Quad, inner: Quad) => polygonArea(outer) > polygonArea(inner) && quadContains(outer, inner);

function fillsFrame(quad: Quad, size: Size) {
  const xs = quad.map((p) => p.x), ys = quad.map((p) => p.y);
  return coverage(quad, size) >= TIGHT.area
    && Math.min(...xs) <= TIGHT.gap * size.width && Math.max(...xs) >= (1 - TIGHT.gap) * size.width
    && Math.min(...ys) <= TIGHT.gap * size.height && Math.max(...ys) >= (1 - TIGHT.gap) * size.height;
}

/** The corners of the image, starting at the one nearest to the first corner of `like`. */
export function wholeImage(like: Quad, size: Size): Quad {
  const corners = fullImageQuad(size);
  const turned = [0, 1, 2, 3].map((turn) => corners.map((_, i) => corners[(i + turn) % 4]) as Quad);
  const spread = (quad: Quad) => quad.reduce((sum, p, i) => sum + dist(p, like[i]), 0);
  return turned.reduce((best, quad) => spread(quad) < spread(best) ? quad : best);
}

/** A tight print becomes the whole image so that nothing is cut; otherwise quads inside a larger one (stickers, name plates) are dropped and tiny ones go last. */
export function selectPrints<T extends BromideDetection>(found: T[], size: Size): T[] {
  const tight = found.find((detection) => fillsFrame(detection.quad, size));
  if (tight) return [{ ...tight, quad: wholeImage(tight.quad, size) }];
  return found
    .filter((detection) => !found.some((other) => nests(other.quad, detection.quad)))
    .sort((a, b) => Number(isTinyPrint(a.quad, size)) - Number(isTinyPrint(b.quad, size)));
}

/** Used when the model found only tiny shapes: a much larger classical quad replaces what it contains, unless it holds several of them and is a tray or table. */
export function withClassicalQuad(quads: Quad[], classical: Quad | null, size: Size): Quad[] {
  if (!classical || !quads.every((quad) => isTinyPrint(quad, size))) return quads;
  const largest = Math.max(0, ...quads.map(polygonArea));
  const inside = quads.filter((quad) => nests(classical, quad));
  if (inside.length < 2 && polygonArea(classical) >= CONTAINER_RATIO * largest) return [classical, ...quads.filter((quad) => !inside.includes(quad))];
  return quads.some((quad) => nests(quad, classical) || nests(classical, quad) || quadOverlap(quad, classical) >= NMS_IOU) ? quads : [...quads, classical];
}

/** The Cheki model saw nothing, or only a tiny shape such as a sticker. Import and the live camera both decide with this. */
export const chekiMissed = (cheki: Quad | null, size: Size) => !cheki || isTinyPrint(cheki, size);

/** The Bromide that explains a Cheki miss: any print when nothing was seen, otherwise the one around the tiny shape. */
export function enclosingPrint(found: BromideDetection[], cheki: Quad | null, size: Size) {
  const center = cheki && { x: cheki.reduce((sum, p) => sum + p.x, 0) / 4, y: cheki.reduce((sum, p) => sum + p.y, 0) / 4 };
  return found.find(({ quad }) => !isTinyPrint(quad, size) && (!center || quadContains(quad, [center, center, center, center])));
}

export function decodePrints(data: ModelOutput, box: Letterbox, size: Size): FoundPrints {
  const anchors = data.length / ROWS;
  const at = (row: number, i: number) => data instanceof Uint16Array ? fromHalf(data[row * anchors + i]) : data[row * anchors + i];
  const candidates: { index: number; confidence: number; bromide: boolean }[] = [];
  for (let index = 0; index < anchors; index++) {
    const bromide = at(BROMIDE_ROW, index), cheki = at(CHEKI_ROW, index);
    const confidence = Math.max(bromide, cheki);
    if (confidence > MIN_CONFIDENCE) candidates.push({ index, confidence, bromide: bromide >= cheki });
  }
  candidates.sort((a, b) => b.confidence - a.confidence);
  const kept: (BromideDetection & { bromide: boolean })[] = [];
  for (const { index, confidence, bromide } of candidates) {
    const quad = Array.from({ length: 4 }, (_, k) => ({
      x: Math.max(0, Math.min(size.width, (at(CORNER_ROW + k * 3, index) - box.left) / box.scale)),
      y: Math.max(0, Math.min(size.height, (at(CORNER_ROW + k * 3 + 1, index) - box.top) / box.scale))
    })) as Quad;
    if (isConvexQuad(quad) && kept.every((other) => quadOverlap(quad, other.quad) < NMS_IOU)) kept.push({ quad, confidence, bromide });
  }
  const prints = selectPrints(kept, size), only = (wanted: boolean) => prints.filter(({ bromide }) => bromide === wanted).map(({ quad, confidence }) => ({ quad, confidence }));
  return { bromides: only(true), films: only(false) };
}

export async function detectPrints(source: RGBAImage): Promise<FoundPrints> {
  const box = letterbox(source.width, source.height);
  const atModelSize = box.width === source.width && box.height === source.height;
  const content = atModelSize ? source : resizeCard(source, box.width, box.height, false, "low");
  const tensor = packLetterbox(content.data, box);
  const output = await runChekiModel("bromide", tensor, [1, 3, POSE_SIZE, POSE_SIZE]);
  const { bromides, films } = decodePrints(output, { ...box, scale: 1 }, content);
  const inSource = (quad: Quad) => atModelSize ? quad : quad.map(({ x, y }) => ({ x: x * source.width / content.width, y: y * source.height / content.height })) as Quad;
  const refined = refineBromides(content, bromides.map(({ quad }) => quad));
  const laid = refined.map(inSource), instax = films.map(({ quad, confidence }) => ({ quad: inSource(quad), confidence })), all = [...laid, ...instax.map(({ quad }) => quad)];
  return { bromides: bromides.map(({ confidence }, i) => ({ quad: ontoPaper(source, laid[i], all), confidence })), films: instax };
}

export const detectBromides = async (source: RGBAImage) => (await detectPrints(source)).bromides;
