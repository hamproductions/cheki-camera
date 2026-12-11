import type { Regions } from "./regions";
export type CensorStyle = "blur" | "pixelate" | "mosaic";
export type CensorEdit = { mask: Blob; style: CensorStyle; strength: number; regions?: Regions; regionSize?: { width: number; height: number }; baseMask?: Blob | null };
export type Face = { x: number; y: number; w: number; h: number; score: number };

export type FaceRequest = { id: number; image: Blob };
export type FaceResponse =
  | { id: number; progress: number }
  | { id: number; faces: Face[] }
  | { id: number; error: string };
