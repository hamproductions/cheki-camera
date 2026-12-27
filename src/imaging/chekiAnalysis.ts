import { cardHomography, cardQuad, ChekiInk, decodeInk, fillsImage, fullImageQuad, INK_HEIGHT, INK_WIDTH, MIN_CONFIDENCE, packTensor, photoRectFromInner, snapToImage } from "./chekiModel";
import { matteInk } from "./chekiMatte";
import { refineQuad } from "./chekiRefine";
import { runChekiModel } from "./chekiRuntime";
import { openStrips } from "./chekiStrips";
import { detectChekiQuads, resizeCard, warpCard } from "./chekiVision";
import { CropOptions } from "./cropModes";
import { Rect, rectQuad } from "./innerPhoto";
import { RGBAImage } from "./raster";
import { nearestKind } from "./scan";
import { rethrowModelError } from "../engine/errors";
import { snapDetected } from "./outerSnap";

export async function detectRefinedQuads(source: RGBAImage) {
  const cards = await detectChekiQuads(source);
  if (cards.every((card) => snapToImage(card.outer, source))) return cards;
  try {
    const strips = openStrips(source);
    let refined;
    try {
      refined = cards.map((card) => snapToImage(card.outer, source) ? card.outer : refineQuad(card.outer, source, strips.sample).quad);
    } finally {
      strips.close();
    }
    const candidates = cards.map((card) => card.outer);
    const result = snapDetected(source, { quad: candidates[0] ?? null, candidates, innerCandidates: cards.map((card) => card.inner) }, (quad) => refined[candidates.indexOf(quad)]);
    return cards.map((card, i) => ({ ...card, outer: result.candidates[i] }));
  } catch (e) {
    console.warn("Cheki edge refinement failed", e);
    return cards;
  }
}

export async function detectChekiPrint(source: RGBAImage, chekiType?: CropOptions["chekiType"]) {
  try {
    const cards = (await detectRefinedQuads(source)).filter((card) => card.confidence >= MIN_CONFIDENCE);
    if (!cards.length) return null;
    const candidates = cards.map((card) => snapToImage(card.outer, source) ?? card.outer);
    return {
      status: "ok" as const,
      confidence: cards[0].confidence,
      quad: candidates[0],
      candidates,
      innerCandidates: cards.map((card) => card.inner),
      selectionCandidates: candidates,
      kind: chekiType && chekiType !== "auto" ? chekiType : nearestKind(candidates[0], source, cards[0].inner),
      imageSize: { width: source.width, height: source.height },
      oriented: true
    };
  } catch (e) {
    rethrowModelError(e);
    console.warn("Cheki model detection failed", e);
    return null;
  }
}

/** `window` is the photo inside a finished print, from 0 to 1, when it is known. Otherwise the print is looked for. */
export async function analyzeChekiInk(source: RGBAImage, window: Rect | null = null): Promise<ChekiInk> {
  const inner = window && rectQuad({ x: window.x * source.width, y: window.y * source.height, w: window.w * source.width, h: window.h * source.height });
  const card = inner ? { outer: fullImageQuad(source), inner } : await detectRefinedQuads(source).then((cards) => cards.find((found) => found.confidence >= MIN_CONFIDENCE), (error) => { rethrowModelError(error); return undefined; });
  const whole = !card || fillsImage(card.outer, source);
  const outer = whole ? fullImageQuad(source) : card.outer;
  const cardFromImage = cardHomography(outer, source);
  if (!cardFromImage) throw new Error("Card corners are degenerate");
  const upright = cardQuad(outer);
  const quarterTurn = upright !== outer;
  const cardImage = whole ? resizeCard(source, INK_WIDTH, INK_HEIGHT, quarterTurn) : warpCard(source, upright, INK_WIDTH, INK_HEIGHT);
  const logits = await runChekiModel("ink", packTensor(cardImage.data, 4, INK_WIDTH * INK_HEIGHT), [1, 3, INK_HEIGHT, INK_WIDTH]);
  const photoRect = card ? photoRectFromInner(cardFromImage, card.inner, source) : null;
  return { photoRect, cardFromImage, quarterTurn, ...matteInk(cardImage, decodeInk(logits), photoRect) };
}
