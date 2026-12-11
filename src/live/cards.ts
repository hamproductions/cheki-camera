import { detectBromides, isTinyPrint } from "../imaging/bromideModel";
import { ChekiDetectionResult } from "../imaging/chekiModel";
import { detectChekiQuads } from "../imaging/chekiVision";
import { classifyItemType } from "../imaging/itemType";
import type { RGBAImage } from "../imaging/raster";
import type { Format } from "../types";

const CLASSIFY_MS = 2000;

export type Card = Pick<ChekiDetectionResult, "outer" | "confidence">;

const bromideCards = async (source: RGBAImage): Promise<Card[]> => (await detectBromides(source)).map(({ quad, confidence }) => ({ outer: quad, confidence }));

export function createCardFinder(now = () => performance.now()) {
  let mode: Format | undefined;
  let bromide = false;
  let classifiedAt = -Infinity;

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
    if (mode || now() - classifiedAt < CLASSIFY_MS) return cards;
    classifiedAt = now();
    const found = await bromideCards(source);
    bromide = !!found.length && !isTinyPrint(found[0].outer, source) && (await classifyItemType(source, found[0].outer))?.type === "bromide";
    return bromide ? found : cards;
  };

  return { find, reset, mode: () => mode, format: () => bromide ? "bromide" as const : undefined };
}
