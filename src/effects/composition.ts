import { GLOSS_STOPS, GradientStops, SPECULAR_STOPS } from "./light";
import { FoilBlend, glossReflection, metallicLayers } from "./patterns";

export type FoilPaint = { blend: FoilBlend; opacity: number } & (
  | { texture: HTMLCanvasElement; shift: number; stops?: never }
  | { stops: GradientStops; texture?: never }
);

export function glossPaints(aspect: number): FoilPaint[] {
  return [
    { texture: glossReflection(aspect), shift: -1, blend: "screen", opacity: 1 },
    { stops: GLOSS_STOPS, blend: "screen", opacity: 1 }
  ];
}

export function inkPaints(aspect: number): FoilPaint[] {
  return [...metallicLayers(aspect), { stops: SPECULAR_STOPS, blend: "screen", opacity: 1 }];
}
