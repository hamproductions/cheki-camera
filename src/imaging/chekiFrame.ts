import { fullImageQuad } from "./chekiModel";
import { warpCard } from "./chekiVision";
import { polygonArea, Quad, quadSides } from "./geometry";
import { InnerPhoto, TOP_MARGIN_MM } from "./innerPhoto";
import { snapSide, snapWindow } from "./innerSnap";
import { toLab } from "./photoNeutral";
import { PRINT_PROFILES, PrintProfile } from "./profiles";
import { RGBAImage } from "./raster";

const HEIGHT = 640;
const SHAPE_TOLERANCE = 0.08;
const SAMPLES = 40;
const SAME_COLOR = 14;
const CLEAR_MM = 1;
const FILLS_IMAGE = 0.9;
/** On the owner's 303 labelled photos 198 of 224 cheki meet all of these and none of the 79 bromides does. */
const STRONG = { edgeMm: 2.5, light: 45, unevenMargin: 12 };

export type Band = { L: number; C: number; a: number; b: number; flat: number };
export type FrameEvidence = {
  kind: PrintProfile["kind"];
  quad: Quad;
  /** How far the sharp edge found near each template side (top, right, bottom, left) sits from it, in mm; null when there is none. */
  edges: (number | null)[];
  /** The four margins around the template window, same order. */
  bands: (Band | null)[];
};

const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1];

function band({ width, height, data }: RGBAImage, x0: number, y0: number, x1: number, y1: number): Band | null {
  const pixels: number[][] = [];
  const stepX = Math.max(1, Math.floor((x1 - x0) / SAMPLES)), stepY = Math.max(1, Math.floor((y1 - y0) / SAMPLES));
  for (let y = Math.max(0, Math.round(y0)); y < Math.min(height, y1); y += stepY) {
    for (let x = Math.max(0, Math.round(x0)); x < Math.min(width, x1); x += stepX) {
      const o = (y * width + x) * 4;
      pixels.push(toLab(data[o], data[o + 1], data[o + 2]));
    }
  }
  if (pixels.length < 8) return null;
  const [L, a, b] = [0, 1, 2].map((c) => median(pixels.map((p) => p[c])));
  const flat = pixels.filter((p) => Math.hypot(p[0] - L, p[1] - a, p[2] - b) < SAME_COLOR).length / pixels.length;
  return { L, a, b, C: Math.hypot(a, b), flat };
}

function measure(print: RGBAImage, { photo }: PrintProfile) {
  const mm = print.height / 86, W = print.width, H = print.height;
  const x0 = (W - photo.width * mm) / 2, x1 = x0 + photo.width * mm;
  const y0 = TOP_MARGIN_MM * mm, y1 = y0 + photo.height * mm;
  const edges = [
    { vertical: false, at: y0, from: x0, to: x1, inward: 1 as const, size: H },
    { vertical: true, at: x1, from: y0, to: y1, inward: -1 as const, size: W },
    { vertical: false, at: y1, from: x0, to: x1, inward: -1 as const, size: H },
    { vertical: true, at: x0, from: y0, to: y1, inward: 1 as const, size: W }
  ].map((side) => {
    const edge = snapSide(print, side);
    return edge && (edge.at((side.from + side.to) / 2) - side.at) / mm;
  });
  const gap = CLEAR_MM * mm;
  const bands = [
    band(print, x0, gap, x1, y0 - gap),
    band(print, x1 + gap, y0, W - gap, y1),
    band(print, x0, y1 + gap, x1, H - gap),
    band(print, gap, y0, x0 - gap, y1)
  ];
  return { edges, bands };
}

/** Lays the instax templates over the region in every orientation whose shape fits, and reports what is actually there. */
export function frameEvidence(source: RGBAImage, region: Quad): FrameEvidence[] {
  return PRINT_PROFILES.flatMap((profile) => [0, 1, 2, 3].flatMap((turn) => {
    const quad = [0, 1, 2, 3].map((i) => region[(i + turn) % 4]) as Quad;
    const { top, bottom, left, right } = quadSides(quad);
    const shape = (top + bottom) / (left + right), expected = profile.width / profile.height;
    if (Math.abs(shape / expected - 1) > SHAPE_TOLERANCE) return [];
    const print = warpCard(source, quad, Math.round(HEIGHT * expected), HEIGHT);
    return [{ kind: profile.kind, quad, ...measure(print, profile) }];
  }));
}

/** How unlike one sheet of paper the third most deviant margin is; ink may spoil one of the four. */
function unevenness(bands: Band[]) {
  const middle = (key: "L" | "a" | "b") => {
    const sorted = bands.map((b) => b[key]).sort((x, y) => x - y);
    return (sorted[1] + sorted[2]) / 2;
  };
  const L = middle("L"), a = middle("a"), b = middle("b");
  return { light: L, uneven: bands.map((m) => Math.hypot((m.L - L) / 2, m.a - a, m.b - b)).sort((x, y) => x - y)[2] };
}

function isStrong({ edges, bands }: FrameEvidence) {
  if (!edges.every((offset) => offset !== null && Math.abs(offset) <= STRONG.edgeMm) || !bands.every((b) => b)) return false;
  const { light, uneven } = unevenness(bands as Band[]);
  return light >= STRONG.light && uneven <= STRONG.unevenMargin;
}

const misfit = ({ edges }: FrameEvidence) => edges.reduce<number>((sum, offset) => sum + Math.abs(offset ?? 0), 0);

/** The instax film a quad plainly is, turned upright, or null. `off` is how far (mm) the photo's worst side lies from where the film has it. */
export function filmOf(source: RGBAImage, quad: Quad): Pick<FrameEvidence, "kind" | "quad"> & { off: number } | null {
  const [found] = frameEvidence(source, quad).filter(isStrong).sort((a, b) => misfit(a) - misfit(b));
  return found ? { ...found, off: Math.max(...found.edges.map((offset) => Math.abs(offset ?? 0))) } : null;
}

/** The photo window of an upright wide or square print, whose frame the corner model doesn't know. */
export function filmWindow(print: RGBAImage): InnerPhoto | null {
  const whole = fullImageQuad(print);
  const found = filmOf(print, whole);
  if (!found || found.kind === "mini" || found.quad[0] !== whole[0]) return null;
  const { width, photo } = PRINT_PROFILES.find(({ kind }) => kind === found.kind)!;
  const mm = print.height / 86, scale = print.width / width;
  const rect = { x: (width - photo.width) / 2 * scale, y: TOP_MARGIN_MM * mm, w: photo.width * scale, h: photo.height * mm };
  return { source: "profile", ...snapWindow(print, rect) };
}

/** `quad` is what the frame was found in, its thick margin between the third and fourth corner. */
export type ChekiFrame = { kind: FrameEvidence["kind"]; quad: Quad; wholeImage: boolean };

/**
 * An instax frame that is plainly there: the photo window sits where the film template puts it, thick margin at
 * the bottom, with light paper all round. Looks inside the detected quad first, then at the whole image, which is
 * what an already-cropped cheki fills. In a photo of a print an occluded margin can make the upside-down template fit
 * better, so there it settles the type only, and which way up a mini print is stays with the corner model.
 */
export function findChekiFrame(source: RGBAImage, detected: Quad | null): ChekiFrame | null {
  for (const [region, wholeImage] of [[detected, false], [fullImageQuad(source), true]] as const) {
    const [found] = region ? frameEvidence(source, region).filter(isStrong).sort((a, b) => misfit(a) - misfit(b)) : [];
    if (found) return { kind: found.kind, quad: found.quad, wholeImage: wholeImage || polygonArea(region!) >= FILLS_IMAGE * source.width * source.height };
  }
  return null;
}
