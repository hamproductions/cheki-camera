import { GLOSS_STOPS, GradientStops, SPECULAR_STOPS } from "./light";
import { SATIN_STOPS } from "./material";
import { FoilBlend, glossReflection, glossWash, metallicLayers } from "./patterns";

export type FoilPaint = { blend: FoilBlend; opacity: number } & (
  | { texture: HTMLCanvasElement; shift: number; stops?: never }
  | { stops: GradientStops; texture?: never }
);

export function glossPaints(aspect: number): FoilPaint[] {
  return [
    { texture: glossWash(aspect), shift: -0.4, blend: "screen", opacity: 1 },
    { texture: glossReflection(aspect), shift: -1, blend: "screen", opacity: 1 },
    { stops: GLOSS_STOPS, blend: "screen", opacity: 1 }
  ];
}

export function satinPaints(): FoilPaint[] {
  return [{ stops: SATIN_STOPS, blend: "screen", opacity: 1 }];
}

export function inkPaints(aspect: number): FoilPaint[] {
  return [...metallicLayers(aspect), { stops: SPECULAR_STOPS, blend: "screen", opacity: 1 }];
}
