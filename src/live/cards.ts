import { BromideDetection, chekiMissed, detectBromides, enclosingPrint, isTinyPrint } from "../imaging/bromideModel";
import { ChekiDetectionResult, MIN_CONFIDENCE } from "../imaging/chekiModel";
import { detectChekiQuads } from "../imaging/chekiVision";
import { classifyItemType } from "../imaging/itemType";
import type { RGBAImage } from "../imaging/raster";
import type { Format } from "../types";

const CLASSIFY_MS = 2000;

export type Card = Pick<ChekiDetectionResult, "outer" | "confidence">;

const asCards = (found: BromideDetection[]): Card[] => found.map(({ quad, confidence }) => ({ outer: quad, confidence }));
const bromideCards = async (source: RGBAImage) => asCards(await detectBromides(source));

async function looksBromide(source: RGBAImage, cards: Card[], found: BromideDetection[]) {
  const cheki = cards.find((card) => card.confidence >= MIN_CONFIDENCE)?.outer ?? null;
  if (chekiMissed(cheki, source) && enclosingPrint(found, cheki, source)) return true;
  return !!found.length && !isTinyPrint(found[0].quad, source) && (await classifyItemType(source, found[0].quad))?.type === "bromide";
}

export function createCardFinder(now = () => performance.now()) {
  let mode: Format | undefined;
  let bromide = false;
  let classifiedAt = -Infinity;
  let shown = false;

  const reset = (next: Format | undefined) => {
    mode = next;
    bromide = next === "bromide";
    classifiedAt = -Infinity;
  };

  const find = async (source: RGBAImage): Promise<Card[]> => {
    if (mode === "bromide") return bromideCards(source);
    if (bromide) {
      const found = await bromideCards(source);
      if (found.length) return found;
      bromide = false;
    }
    const cards = await detectChekiQuads(source);
    const first = !shown;
    shown = true;
    if (first && cards.some((card) => card.confidence >= MIN_CONFIDENCE)) return cards;
    if (mode || now() - classifiedAt < CLASSIFY_MS) return cards;
    classifiedAt = now();
    const found = await detectBromides(source);
    bromide = await looksBromide(source, cards, found);
    return bromide ? asCards(found) : cards;
  };

  return { find, reset, mode: () => mode, format: () => bromide ? "bromide" as const : undefined };
}
