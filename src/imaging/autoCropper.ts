import { scanOpenCvPrint, rectifyOpenCvQuad, loadOpenCv } from "./openCvScan";
import { CropOptions, rectifyPhoto } from "./cropModes";
import { detectPhotoQuad } from "./photoDetect";
import { Quad, polygonArea, quadAspect } from "./geometry";
import { quadContains, quadOverlap } from "./quadOverlap";
import { DetectionStatus } from "./printDetect";
import { matchProfile, PRINT_PROFILES, PrintKind } from "./profiles";
import { RGBAImage, rotateQuarterTurns } from "./raster";
import { nearestKind } from "./scan";
import { FinishOptions, finishPrint, OUTPUT_QUALITY } from "./finishPrint";
import { detectChekiPrint } from "./chekiAnalysis";
import { settleDetected, sidesOnEdge, snapDetected } from "./outerSnap";
import { ChekiFrame, filmOf, filmWindow, findChekiFrame } from "./chekiFrame";
import { BromideDetection, chekiMissed, detectBromides, enclosingPrint, isTinyPrint, withClassicalQuad } from "./bromideModel";
import { fullImageQuad, imageBoundsTurn } from "./chekiModel";
import { InnerPhoto, Rect, scaleInner } from "./innerPhoto";
import { FilmFit, filmFromWindows } from "./filmFit";
import { filmShape } from "./filmShape";
import { photosOnPaper } from "./paperWindow";
import { knownInnerPhoto, modelInnerPhoto } from "./innerModel";
import { FrameCall, judgeFrame } from "./frameDecision";
import { pictureGain } from "./pictureGain";
import { cropGain, frameGainGrid, GainGrid } from "./printEnhance";
import { cardTurns, photoTurns } from "./faceOrientation";
import { warpCard } from "./chekiVision";
import { sleeveQuad, trimEdges } from "./edgeTrim";
import { classifyItemType, DetectedItemType } from "./itemType";
import { decodeToRGBA, encodeJpegDataUrl } from "../engine/codec";
import FaceDetector, { readFaces } from "../engine/faces";
import { timed, timedSync } from "../engine/progress";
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
export type PhotoDetection = { bromides?: BromideDetection[] };

const bromidesFor = async (source: RGBAImage, detection: PhotoDetection) => detection.bromides ??= await detectBromides(source);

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
  console.warn("Face orientation failed", error);
  return 0;
};

const uprightPrint = async (print: RGBAImage, photoOnly: boolean, kind?: PrintKind, known: KnownWindow = null): Promise<PreparedPrint> => {
  const prepared = await chekiPrint(print, photoOnly, kind, known);
  const turns = await cardTurns(prepared.print, prepared.inner?.rect, readFaces).catch(noTurn);
  return turns ? chekiPrint(rotateQuarterTurns(print, turns), photoOnly, kind, known) : prepared;
};

const normalizedWindow = ({ print, inner }: PreparedPrint): Rect | null => inner && { x: inner.rect.x / print.width, y: inner.rect.y / print.height, w: inner.rect.w / print.width, h: inner.rect.h / print.height };

const encodePrint = (print: RGBAImage) => encodeJpegDataUrl(print, OUTPUT_QUALITY / 100);

const finishOptions = (opts: CropOptions | undefined, photoOnly: boolean): FinishOptions => ({ photoOnly, enhance: opts?.enhance, beauty: opts?.beauty, upscale: opts?.upscale, findFaces });

async function preparePrint(uri: string, quad: Quad, opts?: CropOptions): Promise<PreparedPrint | null> {
  const source = await decodeToRGBA(uri);
  if (opts?.mode && opts.mode !== "cheki") {
    const print = rectifyPhoto(source, quad, opts.mode);
    if (!print) throw new Error("Could not correct the selected corners");
    const whole = imageBoundsTurn(quad, source) !== null;
    const flat = opts.mode === "bromide" || opts.mode === "free" || whole ? print : unsleeve(print, true);
    const turns = opts.mode === "bromide" && opts.upright !== false && !whole ? await photoTurns(flat, readFaces).catch(noTurn) : 0;
    return { print: turns ? rotateQuarterTurns(flat, turns) : flat, inner: null, photoOnly: false };
  }
  const kind = opts?.chekiType && opts.chekiType !== "auto" ? opts.chekiType : nearestKind(quad, source);
  const boundsTurn = imageBoundsTurn(quad, source);
  if (boundsTurn !== null) {
    const whole = rotateQuarterTurns(source, opts?.oriented ? (4 - boundsTurn) % 4 : 0);
    const prepare = opts?.oriented && opts.upright !== false ? uprightPrint : chekiPrint;
    return prepare(whole, !!opts?.photoOnly, kind);
  }
  const r = rectifyOpenCvQuad(source, quad, kind, opts?.oriented);
  if (!r.print) return null;
  const prepare = opts?.upright === false ? chekiPrint : uprightPrint;
  return prepare(opts?.oriented ? r.print : await uprightByFaces(r.print), !!opts?.photoOnly, undefined, opts?.inner ? { quad: opts.inner, photo: source } : null);
}

/** The window that belongs to the chosen quad; a quad from elsewhere has none. */
const windowOf = ({ quad, candidates, innerCandidates }: PrintAnalysis) => quad && innerCandidates?.[candidates?.indexOf(quad) ?? -1] || null;

const FRAME_CONFIDENCE = 0.9;

/** When only the whole image shows the frame, the photo is an already-cropped cheki: keep all of it, as imported. */
function framedAnalysis(result: PrintAnalysis, frame: ChekiFrame, source: RGBAImage, chosen: CropOptions["chekiType"]): PrintAnalysis {
  if (!frame.wholeImage) return result;
  const quad = fullImageQuad(source);
  return {
    ...result,
    status: "ok",
    confidence: FRAME_CONFIDENCE,
    quad,
    candidates: [quad],
    innerCandidates: undefined,
    selectionCandidates: [quad],
    kind: chosen && chosen !== "auto" ? chosen : frame.kind,
    oriented: false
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
 * Asks the Bromide model, which finds prints of any shape, when the cheki corners are in doubt. Its print wins when
 * it plainly is an instax film, such as a wide one, or when more of its sides lie on real edges.
 */
async function secondOpinion(result: PrintAnalysis, source: RGBAImage, detection: PhotoDetection): Promise<PrintAnalysis | "bromide" | null> {
  if (!result.oriented || !result.quad || !doubtful(result, source)) return null;
  const cheki = result.quad;
  const centre = { x: cheki.reduce((sum, p) => sum + p.x, 0) / 4, y: cheki.reduce((sum, p) => sum + p.y, 0) / 4 };
  const around = (quad: Quad) => quadContains(quad, [centre, centre, centre, centre]) && quadOverlap(quad, cheki) < DOUBT.same;
  const other = (await bromidesFor(source, detection)).find(({ quad }) => around(quad));
  const quad = other?.quad ?? detectPhotoQuad(await loadOpenCv(), source, "bromide");
  if (!quad || !around(quad)) return null;
  const film = filmOf(source, quad);
  if (film) return { ...result, quad: film.quad, candidates: [film.quad], innerCandidates: undefined, selectionCandidates: [film.quad], kind: film.kind };
  return other && sidesOnEdge(source, quad) >= sidesOnEdge(source, cheki) ? "bromide" : null;
}

/**
 * Three faint edges where the film's measurements put them prove a frame, or two clear ones, if the one below the thick
 * margin is among them, since a white-bordered Bromide has no such margin. One is enough when the corner model saw
 * about the same print.
 */
const FILM = { seen: 3, clear: 25, same: 0.85, windows: 6, shape: 0.03, sure: 0.945, near: 0.9, other: 0.93 };

const middleOf = (quad: Quad) => ({ x: quad.reduce((sum, p) => sum + p.x, 0) / 4, y: quad.reduce((sum, p) => sum + p.y, 0) / 4 });
const covers = (quad: Quad, point: { x: number; y: number }) => quadContains(quad, [point, point, point, point]);

/** Whether a frame calculated from a photo holds up against everything else that was seen. */
function plausibleFilm(film: FilmFit, result: PrintAnalysis, source: RGBAImage, prints: Quad[]) {
  if (film.quad.some(({ x, y }) => x < 0 || y < 0 || x > source.width || y > source.height)) return false;
  const profile = PRINT_PROFILES.find(({ kind }) => kind === film.kind)!, shape = quadAspect(film.quad, source) / (profile.width / profile.height);
  if (Math.abs(Math.log(shape)) > FILM.shape) return false;
  const cheki = result.oriented ? result.quad : null, same = cheki ? quadOverlap(film.quad, cheki) : 0;
  if (film.seen < 4 && cheki && result.kind === "mini" && result.confidence >= FILM.sure && same < FILM.near && film.kind === "mini") return false;
  const proven = film.bottom && (film.seen >= FILM.seen || film.seen === 2 && film.strength >= FILM.clear);
  if (!proven && !(film.seen && same > FILM.same)) return false;
  /** Another print with four plain edges around the same photo is what the photo belongs to. */
  return !prints.some((print) => covers(print, middleOf(film.window)) && quadOverlap(print, film.window) < FILM.other && quadOverlap(print, film.quad) < FILM.other && sidesOnEdge(source, print) === 4);
}

/** A print whose paper can't be told from the table, found by its photo. Null when all four edges are plain to see, or when nothing proves a film. */
async function fromItsPhoto(result: PrintAnalysis, source: RGBAImage, detection: PhotoDetection, chosen: CropOptions["chekiType"]): Promise<PrintAnalysis | null> {
  const { quad } = result;
  if (quad && sidesOnEdge(source, quad) === 4 && filmOf(source, quad)) return null;
  const prints = await bromidesFor(source, detection).then((found) => found.map((print) => print.quad), () => []);
  const sameSpot = (window: Quad) => !quad || covers(quad, middleOf(window)) || covers(window, middleOf(quad));
  const windows = [...photosOnPaper(source), ...result.innerCandidates ?? [], ...quad ? [quad] : [], ...prints].filter(sameSpot).slice(0, FILM.windows);
  const film = filmFromWindows(source, windows, result.oriented ? quad : null, PRINT_PROFILES.filter(({ kind }) => !chosen || chosen === "auto" || kind === chosen));
  if (!film || !plausibleFilm(film, result, source, prints)) return null;
  if (film.seen < 4 && (await classifyItemType(source, film.quad))?.type === "bromide") return null;
  const candidates = [film.quad, ...(result.candidates ?? []).filter((other) => quadOverlap(other, film.quad) < 0.5)];
  return { ...result, status: "ok", confidence: Math.max(result.confidence, FRAME_CONFIDENCE), quad: film.quad, candidates, innerCandidates: [film.window], selectionCandidates: candidates, kind: film.kind, oriented: true };
}

export const AutoCropper = {
  /** In-house four-corner print detection (runs locally; nothing is uploaded). */
  analyze: async (source: RGBAImage, opts?: CropOptions, detection: PhotoDetection = {}): Promise<PrintAnalysis | null> => {
    try {
      const detected = await AutoCropper.detectPrint(source, opts, detection);
      if (!detected || opts?.mode === "free") return detected;
      const chekiMode = (opts?.mode ?? "cheki") === "cheki";
      let result = opts?.mode === "bromide" && detected.status === "ok" ? detected : (detected.oriented ? settleDetected : snapDetected)(source, detected);
      const film = chekiMode ? await fromItsPhoto(result, source, detection, opts?.chekiType).catch((error) => {
        rethrowModelError(error);
        console.warn("Could not look for the frame around the photo", error);
        return null;
      }) : null;
      if (film) result = film;
      let frame = film ? { kind: film.kind as ChekiFrame["kind"], wholeImage: false } : chekiMode ? findChekiFrame(source, result.quad) : null;
      if (chekiMode && !frame) {
        const other = await secondOpinion(result, source, detection);
        if (other === "bromide") return { ...result, oriented: false, itemType: { type: "bromide", confidence: DOUBT.confidence } };
        if (other) {
          result = other;
          frame = findChekiFrame(source, other.quad);
        }
      }
      if (frame) {
        const framed = framedAnalysis(result, frame, source, opts?.chekiType);
        return { ...framed, inner: windowOf(framed), itemType: await classifyItemType(source, framed.quad, true) };
      }
      const cheki = detected.oriented ? detected.quad : null;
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
