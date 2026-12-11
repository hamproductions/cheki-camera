import { Quad } from "./geometry";
import { PrintKind } from "./profiles";
export type ReferenceCandidate = { quad: Quad; score: number; parts: Record<string, number> };
export type ReferenceEvidence = { width: number; height: number; data: Uint8Array | Uint8ClampedArray; white: Uint8Array; gx: Float32Array; gy: Float32Array; quads: Quad[] };
export function scoreReferenceQuads(evidence: ReferenceEvidence, kind: Exclude<PrintKind, "unknown">, candidates?: ReferenceCandidate[], debug?: { raw?: Quad[] }): Quad | null;
export function referenceDetect(cv: unknown, image: HTMLCanvasElement, kind: Exclude<PrintKind, "unknown">, candidates?: ReferenceCandidate[], debug?: { raw?: Quad[] }): Quad | null;
export function referenceMargin(gray: Float32Array, width: number, height: number, quad: Quad, kind: Exclude<PrintKind, "unknown">): "top" | "bottom" | "left" | "right";
