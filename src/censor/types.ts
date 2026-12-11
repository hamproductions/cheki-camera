import type { Regions } from "./regions";
export type CensorStyle = "blur" | "pixelate" | "mosaic" | "emoji";
/** A circle covered by an emoji: centre as a fraction of the image, radius as a fraction of its longer side, emoji angle in radians (0 when absent). */
export type Mark = { x: number; y: number; r: number; a?: number };
export type CensorEdit = {
  mask: Blob;
  style: CensorStyle;
  strength: number;
  emoji?: string;
  marks?: Mark[];
  baseMarks?: Mark[];
  regions?: Regions;
  regionSize?: { width: number; height: number };
  baseMask?: Blob | null;
};
export type Face = { x: number; y: number; w: number; h: number; score: number };

export type FaceRequest = { id: number; image: Blob };
export type FaceResponse =
  | { id: number; progress: number }
  | { id: number; faces: Face[] }
  | { id: number; error: string };
