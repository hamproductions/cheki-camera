import { scanOpenCvPrint, rectifyOpenCvQuad, loadOpenCv } from "./openCvScan";
import { CropOptions, rectifyPhoto } from "./cropModes";
import { detectPhotoQuad } from "./photoDetect";
import { dist, isConvexQuad, lineIntersection, Quad, polygonArea, quadAspect } from "./geometry";
import { quadContains, quadOverlap } from "./quadOverlap";
import { DetectionStatus } from "./printDetect";
import { matchProfile, PRINT_PROFILES, PrintKind } from "./profiles";
import { RGBAImage, rotateQuarterTurns } from "./raster";
import { nearestKind } from "./scan";
import { FinishOptions, finishPrint, OUTPUT_QUALITY } from "./finishPrint";
import { detectChekiPrint } from "./chekiAnalysis";
import { edgeSides, settleDetected, sidesOnEdge, snapDetected, snapQuad } from "./outerSnap";
import { ChekiFrame, filmOf, filmWindow, findChekiFrame } from "./chekiFrame";
import { chekiMissed, detectPrints, enclosingPrint, FoundPrints, isTinyPrint, wholeImage, withClassicalQuad } from "./bromideModel";
import { fillsImage, fullImageQuad, imageBoundsTurn } from "./chekiModel";
import { InnerPhoto, Rect, scaleInner } from "./innerPhoto";
import { FilmFit, filmFromWindows, SHAPE, windowsInside } from "./filmFit";
import { filmShape } from "./filmShape";
import { ontoPaper } from "./paperSides";
import { photosOnPaper } from "./paperWindow";
import { knownInnerPhoto, modelInnerPhoto } from "./innerModel";
import { FrameCall, judgeFrame } from "./frameDecision";
import { pictureGain } from "./pictureGain";
import { cropGain, frameGainGrid, GainGrid } from "./printEnhance";
import { cardTurns, photoTurns } from "./faceOrientation";
import { faceTurns } from "./faceViews";
import { warpCard } from "./chekiVision";
import { sleeveQuad, trimEdges } from "./edgeTrim";
import { classifyItemType, DetectedItemType } from "./itemType";
import { decodeToRGBA, encodeJpegDataUrl } from "../engine/codec";
import FaceDetector, { readFaces } from "../engine/faces";
import { timed, timedSync } from "../engine/progress";
import { CANCELLED } from "../engine/background";
import { rethrowModelError } from "../engine/errors";

export type PrintAnalysis = {
  status: DetectionStatus;
  confidence: number;
  quad: Quad | null;
  candidates?: Quad[];
  innerCandidates?: Quad[];
  inner?: Quad | null;
  selectionCandidates?: Quad[];
  kind: PrintKind;
  itemType?: DetectedItemType | null;
  oriented?: boolean;
  /** Source-image size the quad is expressed in. */
  imageSize: { width: number; height: number };
  reason?: string;
};

async function faceCount(image: RGBAImage) {
  try {
    return (await FaceDetector.detect(encodeJpegDataUrl(image))).length;
  } catch {
    return null;
  }
}

async function findFaces(image: RGBAImage): Promise<Rect[]> {
  const faces = await FaceDetector.detect(encodeJpegDataUrl(image));
  return faces.map(({ frame }) => ({ x: frame?.left ?? 0, y: frame?.top ?? 0, w: frame?.width ?? 0, h: frame?.height ?? 0 }));
}

async function uprightByFaces(image: RGBAImage) {
  if (await faceCount(image) !== 0) return image;
  const flipped = rotateQuarterTurns(image, 2);
  return (await faceCount(flipped) ?? 0) > 0 ? flipped : image;
}

export type CropVariants = { plain: string; enhanced: string; photoWindow: Rect | null; frame: FrameCall | null; gain: GainGrid | null };
type PreparedPrint = { print: RGBAImage; inner: InnerPhoto | null; photoOnly: boolean };
export type PhotoDetection = { prints?: FoundPrints };

const printsFor = async (source: RGBAImage, detection: PhotoDetection) => detection.prints ??= await detectPrints(source);
const bromidesFor = async (source: RGBAImage, detection: PhotoDetection) => (await printsFor(source, detection)).bromides;

const unsleeve = (print: RGBAImage, sleeveOnly = false) => {
  const sleeve = sleeveQuad(print, sleeveOnly);
  return trimEdges(sleeve ? warpCard(print, sleeve.quad, sleeve.width, sleeve.height) : print, sleeveOnly);
};

/** `kind` is given for an already-cropped import, whose shape is then corrected to the film size once the photo window confirms it is a cheki. */
type KnownWindow = { quad: Quad; photo: { width: number; height: number } } | null;

const chekiPrint = async (print: RGBAImage, photoOnly: boolean, kind?: PrintKind, known: KnownWindow = null): Promise<PreparedPrint> => {
  const trimmed = unsleeve(print);
  const inner = (known && knownInnerPhoto(trimmed, known.quad, known.photo)) ?? await modelInnerPhoto(trimmed) ?? filmWindow(trimmed);
  const fitted = kind && inner ? filmShape(trimmed, kind) : trimmed;
  return { print: fitted, inner: inner && scaleInner(inner, fitted.width / trimmed.width, fitted.height / trimmed.height), photoOnly };
};

const noTurn = (error: unknown) => {
  if (error instanceof Error && error.message === CANCELLED) throw error;
  console.warn("Face orientation failed", error);
  return 0;
};

/** Nobody holds a camera sideways for a square picture, so a face that lies on its side there is somebody lying down. */
const isSquare = ({ width, height }: RGBAImage) => matchProfile(Math.max(width, height) / Math.min(width, height)).profile.kind === "square" && height > width;

type TurnRules = Pick<CropOptions, "carefulTurns" | "fourViews" | "leaning">;

async function turnsOf({ print, inner }: PreparedPrint, { carefulTurns = false, fourViews, leaning = false }: TurnRules = {}) {
  if (carefulTurns && isSquare(print)) return 0;
  return fourViews ? faceTurns(print, inner?.rect ?? { x: 0, y: 0, w: print.width, h: print.height }, leaning) : cardTurns(print, inner?.rect, readFaces, carefulTurns);
}

const uprightPrint = async (print: RGBAImage, photoOnly: boolean, rules: TurnRules | undefined, kind?: PrintKind, known: KnownWindow = null): Promise<PreparedPrint> => {
  const prepared = await chekiPrint(print, photoOnly, kind, known);
  const turns = await turnsOf(prepared, rules).catch(noTurn);
  return turns ? chekiPrint(rotateQuarterTurns(print, turns), photoOnly, kind, known) : prepared;
};

const normalizedWindow = ({ print, inner }: PreparedPrint): Rect | null => inner && { x: inner.rect.x / print.width, y: inner.rect.y / print.height, w: inner.rect.w / print.width, h: inner.rect.h / print.height };

const encodePrint = (print: RGBAImage) => encodeJpegDataUrl(print, OUTPUT_QUALITY / 100);

const finishOptions = (opts: CropOptions | undefined, photoOnly: boolean): FinishOptions => ({ photoOnly, enhance: opts?.enhance, beauty: opts?.beauty, upscale: opts?.upscale, findFaces });

async function preparePrint(uri: string, quad: Quad, opts?: CropOptions): Promise<PreparedPrint | null> {
  const source = await decodeToRGBA(uri);
  if (opts?.mode && opts.mode !== "cheki") {
    const print = rectifyPhoto(source, quad, opts.mode);
    if (!print) throw new Error("These corners don't outline a print. Adjust them and try again.");
    const whole = imageBoundsTurn(quad, source) !== null;
    const flat = opts.mode === "bromide" || opts.mode === "free" || whole ? print : unsleeve(print, true);
    const turns = opts.mode === "bromide" && opts.upright !== false && (!whole || opts.carefulTurns) ? await photoTurns(flat, readFaces, !!opts.carefulTurns, whole).catch(noTurn) : 0;
    return { print: turns ? rotateQuarterTurns(flat, turns) : flat, inner: null, photoOnly: false };
  }
  const kind = opts?.chekiType && opts.chekiType !== "auto" ? opts.chekiType : nearestKind(quad, source);
  const boundsTurn = imageBoundsTurn(quad, source);
  if (boundsTurn !== null) {
    const whole = rotateQuarterTurns(source, opts?.oriented ? (4 - boundsTurn) % 4 : 0);
    return opts?.oriented && opts.upright !== false ? uprightPrint(whole, !!opts.photoOnly, opts, kind) : chekiPrint(whole, !!opts?.photoOnly, kind);
  }
  const r = rectifyOpenCvQuad(source, quad, kind, opts?.oriented);
  if (!r.print) return null;
  const print = opts?.oriented ? r.print : await uprightByFaces(r.print), known = opts?.inner ? { quad: opts.inner, photo: source } : null;
  return opts?.upright === false ? chekiPrint(print, !!opts.photoOnly, undefined, known) : uprightPrint(print, !!opts?.photoOnly, opts, undefined, known);
}

/** The window that belongs to the chosen quad; a quad from elsewhere has none. */
const windowOf = ({ quad, candidates, innerCandidates }: PrintAnalysis) => quad && innerCandidates?.[candidates?.indexOf(quad) ?? -1] || null;

const FRAME_CONFIDENCE = 0.9;

/** When only the whole image shows the frame, the photo is an already-cropped cheki: keep all of it, turned so that the thick margin is at the bottom. */
function framedAnalysis(result: PrintAnalysis, frame: ChekiFrame, source: RGBAImage, chosen: CropOptions["chekiType"]): PrintAnalysis {
  if (!frame.wholeImage) return result;
  const quad = wholeImage(frame.quad, source);
  return {
    ...result,
    status: "ok",
    confidence: FRAME_CONFIDENCE,
    quad,
    candidates: [quad],
    innerCandidates: undefined,
    selectionCandidates: [quad],
    kind: chosen && chosen !== "auto" ? chosen : frame.kind,
    oriented: true
  };
}

/** The corner model learned mini prints. On other shapes it is less sure of itself, or its corners fit no film. */
const DOUBT = { confidence: 0.945, shape: 0.04, same: 0.96 };

function doubtful({ quad, confidence }: PrintAnalysis, source: RGBAImage) {
  if (!quad) return false;
  const aspect = quadAspect(quad, source);
  return confidence < DOUBT.confidence || matchProfile(Math.max(aspect, 1 / aspect)).error > DOUBT.shape;
}

/**
 * The first of the quads that is an instax film with all four sides on real edges, or else the one with the most. The
 * film's measurements also tell which way up it is, which the corner model only knows for mini prints.
 */
async function plainestFilm(source: RGBAImage, quads: (() => Quad | null | undefined | Promise<Quad | null | undefined>)[], fits: (quad: Quad, kind: PrintKind) => boolean) {
  let best: ReturnType<typeof filmOf> = null, most = -1;
  for (const next of quads) {
    const quad = await next(), film = quad && filmOf(source, quad);
    if (!film || !fits(quad, film.kind)) continue;
    const sides = sidesOnEdge(source, quad);
    if (sides > most) [best, most] = [film, sides];
    if (sides === 4) break;
  }
  return best;
}

/** The chosen print first, then the other prints in the photo, so that each can still be picked. */
function withOthers(quad: Quad, { candidates = [] }: PrintAnalysis) {
  const all = [quad, ...candidates.filter((other) => quadOverlap(other, quad) < 0.5 && !covers(quad, middleOf(other)))];
  return { candidates: all, selectionCandidates: all };
}

/**
 * Asks the Bromide model, which finds prints of any shape, and the plain edges in the photo when the cheki corners are
 * in doubt or the print is a film the corner model never learned. Their print wins when it plainly is an instax film,
 * such as a wide one, or when more of its sides lie on real edges.
 */
async function secondOpinion(result: PrintAnalysis, frame: ChekiFrame | null, source: RGBAImage, detection: PhotoDetection): Promise<PrintAnalysis | "bromide" | null> {
  const cheki = result.quad;
  if (!result.oriented || !cheki || (frame ? frame.kind === "mini" || frame.wholeImage : !doubtful(result, source))) return null;
  const around = (quad: Quad) => covers(quad, middleOf(cheki)), same = (quad: Quad) => quadOverlap(quad, cheki) >= DOUBT.same;
  const bromide = async () => (await bromidesFor(source, detection)).find(({ quad }) => around(quad) && !same(quad))?.quad;
  /** Only to see whether it is film after all: a Bromide has no shape that could tell a wrong side from its picture. */
  const asFilm = async () => {
    const { bromides, films } = await printsFor(source, detection), found = await bromide();
    return found && ontoPaper(source, found, [...bromides, ...films].map(({ quad }) => quad));
  };
  const plainEdges = async () => detectPhotoQuad(await loadOpenCv(), source, "bromide");
  const instax = async () => {
    const found = (await printsFor(source, detection)).films.find(({ quad }) => around(quad));
    return found && snapQuad(source, found.quad).quad;
  };
  const film = await plainestFilm(source, [() => frame && cheki, asFilm, plainEdges, instax], (quad, kind) => around(quad) && (kind !== "mini" || !same(quad)));
  if (film) return { ...result, quad: film.quad, ...withOthers(film.quad, result), innerCandidates: undefined, kind: film.kind };
  const other = !frame && await bromide();
  if (!other) return null;
  const clear = sidesOnEdge(source, cheki);
  return imageBoundsTurn(other, source) !== null && clear < FILM.seen || sidesOnEdge(source, other) >= clear ? "bromide" : null;
}

/** The chosen print with every side at the end of its paper. */
function onItsPaper(result: PrintAnalysis, source: RGBAImage): PrintAnalysis {
  const { quad } = result, placed = quad && !fillsImage(quad, source) ? ontoPaper(source, quad, [...result.candidates ?? [], ...result.selectionCandidates ?? []]) : quad;
  if (!quad || !placed || placed === quad) return result;
  const swapped = (quads?: Quad[]) => quads?.map((other) => other === quad ? placed : other);
  return { ...result, quad: placed, candidates: swapped(result.candidates), selectionCandidates: swapped(result.selectionCandidates) };
}

const middleOf = (quad: Quad) => ({ x: quad.reduce((sum, p) => sum + p.x, 0) / 4, y: quad.reduce((sum, p) => sum + p.y, 0) / 4 });
const covers = (quad: Quad, point: { x: number; y: number }) => quadContains(quad, [point, point, point, point]);

/**
 * Three faint edges where the film's measurements put them prove a frame, or two clear ones, if the one below the thick
 * margin is among them, since a white-bordered Bromide has no such margin, or if three are plain to see. Fewer are
 * enough when the corner model saw about the same print.
 */
const FILM = { seen: 3, clear: 25, same: 0.85, guesses: 10, shape: 0.045, strong: 40, beside: 0.012, sure: 0.945, near: 0.9, other: 0.93, placed: 2, exact: 1, nearly: 1.6 };

const BROMIDE = { sure: 0.94, likely: 0.6, shape: 0.035 };

/** The corner model only sees mini prints this clearly. */
const surelyCheki = ({ oriented, kind, confidence }: PrintAnalysis) => !!oriented && kind === "mini" && confidence >= FILM.sure;

/** How far a quad's shape is from its film's, as a share. */
function shapeError({ quad, kind }: Pick<FilmFit, "quad" | "kind">, source: RGBAImage) {
  const { width, height } = PRINT_PROFILES.find((profile) => profile.kind === kind)!;
  return Math.abs(Math.log(quadAspect(quad, source) / (width / height)));
}

/** How many corners further `other` starts, for two quads around the same print. */
function turnBetween(quad: Quad, other: Quad) {
  const apart = (turn: number) => quad.reduce((sum, p, i) => sum + dist(p, other[(i + turn) % 4]), 0);
  return [0, 1, 2, 3].reduce((best, next) => apart(next) < apart(best) ? next : best);
}

/** Whether a frame calculated from a photo holds up against everything else that was seen. */
function plausibleFilm(film: FilmFit, result: PrintAnalysis, source: RGBAImage, prints: Quad[]) {
  if (film.quad.some(({ x, y }) => x < 0 || y < 0 || x > source.width || y > source.height)) return false;
  if (shapeError(film, source) > SHAPE) return false;
  const cheki = result.oriented ? result.quad : null, same = cheki ? quadOverlap(film.quad, cheki) : 0;
  if (!cheki && isTinyPrint(film.quad, source)) return false;
  /** The corner model knows which way up a mini print is. A frame that says otherwise was fitted to a wrong line. */
  if (cheki && result.kind === "mini" && film.kind === "mini" && same > FILM.same && turnBetween(cheki, film.quad)) return false;
  if (film.seen < 4 && surelyCheki(result) && same < FILM.near && film.kind === "mini") return false;
  const proven = film.bottom ? film.seen >= FILM.seen || film.strength >= FILM.clear : film.seen >= FILM.seen && (film.paper >= FILM.seen || film.strength >= FILM.strong);
  if (!proven && same <= FILM.same) return false;
  /** Another print with four plain edges around the same photo is what the photo belongs to. */
  return !prints.some((print) => covers(print, middleOf(film.window)) && quadOverlap(print, film.window) < FILM.other && quadOverlap(print, film.quad) < FILM.other && sidesOnEdge(source, print) === 4);
}

/** A Bromide with a white border can pass for film. Where the type model takes the print for one, everything has to fit. */
async function looksLikeBromide(film: FilmFit, source: RGBAImage) {
  const found = await classifyItemType(source, film.quad);
  if (found?.type !== "bromide") return false;
  return found.confidence >= BROMIDE.sure || film.seen < FILM.seen || film.photo < 4 || found.confidence >= BROMIDE.likely && film.shape > BROMIDE.shape;
}

/** The calculated frame, except for the sides that are plain to see within `reach` pixels of it. Further away a clear line is the edge of a sleeve. */
function withClearSides(seen: Quad, clear: boolean[], calculated: Quad, reach: number) {
  const turn = turnBetween(seen, calculated);
  const lines = calculated.map((_, i) => {
    const side = (i + 4 - turn) % 4, next = (side + 1) % 4;
    const [a, b] = clear[side] && dist(seen[side], calculated[i]) <= reach && dist(seen[next], calculated[(i + 1) % 4]) <= reach ? [seen[side], seen[next]] : [calculated[i], calculated[(i + 1) % 4]];
    return { p: a, d: { x: b.x - a.x, y: b.y - a.y } };
  });
  const quad = lines.map((line, i) => lineIntersection(lines[(i + 3) % 4], line) ?? calculated[i]) as Quad;
  return isConvexQuad(quad) ? quad : calculated;
}

/** A print whose paper can't be told from the table, found by its photo. Null when its edges are plain to see and lie where the film has them, or when nothing proves a film. */
async function fromItsPhoto(result: PrintAnalysis, source: RGBAImage, detection: PhotoDetection, chosen: CropOptions["chekiType"]): Promise<PrintAnalysis | null> {
  const { quad } = result;
  if (quad && fillsImage(quad, source) || findChekiFrame(source, quad)?.wholeImage) return null;
  const clear = quad ? edgeSides(source, quad) : [], placed = clear.filter(Boolean).length;
  const shown = quad && placed >= FILM.seen ? filmOf(source, quad) : null, off = shown && shapeError(shown, source) <= FILM.shape ? shown.off : Infinity, exact = off <= FILM.exact;
  if (placed === 4 && off <= (surelyCheki(result) ? FILM.nearly : FILM.exact)) return null;
  const prints = await bromidesFor(source, detection).then((found) => found.map((print) => print.quad), () => []);
  const sameSpot = (window: Quad) => !quad || placed < FILM.placed && !surelyCheki(result) || covers(quad, middleOf(window)) || covers(window, middleOf(quad));
  const { films } = await printsFor(source, detection).catch(() => ({ films: [] }));
  const around = [...quad ? [quad] : [], ...prints, ...films.map((print) => print.quad)];
  const guesses = [...result.innerCandidates ?? [], ...photosOnPaper(source), ...around.flatMap((print) => windowsInside(source, print)), ...prints].filter(sameSpot).slice(0, FILM.guesses);
  const film = filmFromWindows(source, guesses, result.oriented ? quad : null, surelyCheki(result), PRINT_PROFILES.filter(({ kind }) => !chosen || chosen === "auto" || kind === chosen));
  if (!film || !plausibleFilm(film, result, source, prints)) return null;
  if (!surelyCheki(result) && await looksLikeBromide(film, source)) return null;
  if (quad) film.quad = withClearSides(quad, clear, film.quad, exact ? Infinity : FILM.beside * Math.max(...film.quad.map((p, i) => dist(p, film.quad[(i + 1) % 4]))));
  return { ...result, status: "ok", confidence: Math.max(result.confidence, FRAME_CONFIDENCE), quad: film.quad, ...withOthers(film.quad, result), innerCandidates: [film.window], kind: film.kind, oriented: true };
}

/** Neither model saw a print and the picture reaches every edge: an already-cropped Bromide, and any rectangle found in it belongs to the picture. */
async function isWholePicture(source: RGBAImage, detection: PhotoDetection) {
  const { bromides, films } = await printsFor(source, detection);
  if (bromides.length || films.length) return false;
  const edges = detectPhotoQuad(await loadOpenCv(), source, "bromide");
  return !!edges && imageBoundsTurn(edges, source) !== null && (await classifyItemType(source, null))?.type === "bromide";
}

export const AutoCropper = {
  /** In-house four-corner print detection (runs locally; nothing is uploaded). */
  analyze: async (source: RGBAImage, opts?: CropOptions, detection: PhotoDetection = {}): Promise<PrintAnalysis | null> => {
    try {
      const detected = await AutoCropper.detectPrint(source, opts, detection);
      if (!detected || opts?.mode === "free") return detected;
      const chekiMode = (opts?.mode ?? "cheki") === "cheki";
      let result = opts?.mode === "bromide" && detected.status === "ok" ? detected : onItsPaper((detected.oriented ? settleDetected : snapDetected)(source, detected), source);
      const film = chekiMode ? await fromItsPhoto(result, source, detection, opts?.chekiType).catch((error) => {
        rethrowModelError(error);
        console.warn("Could not look for the frame around the photo", error);
        return null;
      }) : null;
      if (film) result = onItsPaper(film, source);
      let frame = film ? { kind: film.kind as ChekiFrame["kind"], quad: result.quad!, wholeImage: false } : chekiMode ? findChekiFrame(source, result.quad) : null;
      if (chekiMode && !film) {
        const other = await secondOpinion(result, frame, source, detection);
        if (other === "bromide") return { ...result, oriented: false, itemType: { type: "bromide", confidence: DOUBT.confidence } };
        if (other) {
          result = onItsPaper(other, source);
          frame = findChekiFrame(source, result.quad);
        }
      }
      if (frame) {
        const framed = framedAnalysis(result, frame, source, opts?.chekiType);
        return { ...framed, inner: windowOf(framed), itemType: await classifyItemType(source, framed.quad, true) };
      }
      const cheki = detected.oriented ? detected.quad : null;
      if (chekiMode && !cheki && await isWholePicture(source, detection)) return { ...result, inner: null, itemType: { type: "bromide", confidence: 0 } };
      const print = chekiMode && chekiMissed(cheki, source) ? enclosingPrint(await bromidesFor(source, detection), cheki, source) : undefined;
      return { ...result, inner: windowOf(result), itemType: print ? { type: "bromide", confidence: print.confidence } : await classifyItemType(source, detected.quad) };
    } catch (e) {
      rethrowModelError(e);
      console.warn("Print analysis failed", e);
      return null;
    }
  },

  detectPrint: async (source: RGBAImage, opts?: CropOptions, detection: PhotoDetection = {}): Promise<PrintAnalysis | null> => {
    try {
      if (opts?.mode === "free") {
        return { status: "none", confidence: 0, quad: null, candidates: [], kind: "unknown", imageSize: { width: source.width, height: source.height } };
      }
      if (opts?.mode === "bromide") {
        const found = await bromidesFor(source, detection);
        if (found.length) {
          const detected = found.map(({ quad }) => quad);
          const quads = detected.every((quad) => isTinyPrint(quad, source))
            ? withClassicalQuad(detected, detectPhotoQuad(await loadOpenCv(), source, opts.mode), source)
            : detected;
          const trusted = quads[0] === detected[0];
          return { status: trusted ? "ok" : "low-confidence", confidence: trusted ? found[0].confidence : 0, quad: quads[0], candidates: quads, selectionCandidates: quads, kind: "unknown", oriented: true, imageSize: { width: source.width, height: source.height } };
        }
      }
      if (opts?.mode && opts.mode !== "cheki") {
        const quad = detectPhotoQuad(await loadOpenCv(), source, opts.mode);
        return { status: quad ? "low-confidence" : "none", confidence: 0, quad, candidates: quad ? [quad] : [], kind: "unknown", imageSize: { width: source.width, height: source.height }, reason: "Check the photo's four outer corners" };
      }
      const model = await detectChekiPrint(source, opts?.chekiType);
      if (model) return model;
      const types = opts?.chekiType === "auto" ? ["mini", "square", "wide"] as const : [opts?.chekiType ?? "mini"] as const;
      let r = await scanOpenCvPrint(source, types[0]);
      const scans = [r];
      for (const type of types.slice(1)) {
        const next = await scanOpenCvPrint(source, type);
        scans.push(next);
        if (next.detection.quad && (!r.detection.quad || next.detection.confidence > r.detection.confidence)) r = next;
      }
      const best = r;
      for (const next of scans) {
        if (best.kind !== "mini" && next.detection.quad && best.detection.quad && r.detection.quad && next.detection.confidence >= best.detection.confidence * .75 && quadContains(next.detection.quad, best.detection.quad) && polygonArea(next.detection.quad) > polygonArea(r.detection.quad)) r = next;
      }
      return {
        status: r.detection.status,
        confidence: r.detection.confidence,
        quad: r.detection.quad,
        candidates: r.detection.candidates,
        selectionCandidates: r.detection.selectionCandidates,
        kind: r.kind,
        imageSize: { width: source.width, height: source.height },
        reason: r.detection.reason
      };
    } catch (e) {
      rethrowModelError(e);
      console.warn("Print analysis failed", e);
      return null;
    }
  },

  /** Encodes the plain crop and its enhanced copy (the plain one again when enhance is off) from one decode. Returns null on failure. */
  cropVariants: async (uri: string, quad: Quad, opts?: CropOptions): Promise<CropVariants | null> => {
    try {
      const prepared = await timed("crop", () => preparePrint(uri, quad, opts));
      if (!prepared) return null;
      const frame = prepared.inner ? await timed("crop", () => judgeFrame(prepared.print, prepared.inner!.rect)) : null;
      const { print, inner, photoOnly } = prepared;
      const frameless = opts?.mode === "free" || opts?.mode === "bromide";
      const gain = timedSync("balance", () => frameless ? pictureGain(print) : inner && frame?.kind !== "coloured" ? frameGainGrid(print, inner.rect, frame?.isInk) : null);
      const finish = { ...finishOptions(opts, photoOnly), gain };
      const plain = encodePrint(await finishPrint(prepared.print, prepared.inner, { ...finish, enhance: false }));
      const enhanced = opts?.enhance === false ? plain : encodePrint(await finishPrint(prepared.print, prepared.inner, { ...finish, enhance: true }));
      const photoWindow = normalizedWindow(prepared);
      return { plain, enhanced, photoWindow, gain: gain && photoOnly && photoWindow ? cropGain(gain, photoWindow) : gain, frame: frame && { kind: frame.kind, confidence: frame.confidence } };
    } catch (e) {
      rethrowModelError(e);
      console.warn("Quad crop failed", e);
      return null;
    }
  }
};
