import type { CensorEdit } from "./censor/types";
import type { FrameCall } from "./imaging/frameDecision";
import type { GainGrid } from "./imaging/printEnhance";
import type { ModelFault, OptionalStep } from "./engine/errors";
import type { ChekiTypeSetting } from "./imaging/cropState";
import type { Quad } from "./imaging/geometry";
import type { Rect } from "./imaging/innerPhoto";
import type { PrintKind } from "./imaging/profiles";
import type { FoilPattern } from "./effects/patterns";

export type Format = "cheki" | "bromide" | "free";
export type Size = { width: number; height: number };

export type Settings = {
  format: Format;
  chekiType: ChekiTypeSetting;
  quad: Quad | null;
  turns: number;
  upright: boolean;
  photoOnly: boolean;
  enhance: boolean;
  beauty: boolean;
  upscale: boolean;
  foil: FoilPattern;
};

export type Analysis = {
  quad: Quad | null;
  candidates: Quad[];
  selectionCandidates?: Quad[];
  kind: PrintKind;
  oriented: boolean;
  confidence?: number;
  itemType: string | null;
  imageSize: Size;
};

export type Photo = {
  id: string;
  createdAt: number;
  original: Blob;
  thumb: Blob;
  settings: Settings;
  formatChosen: boolean;
  extracted?: boolean;
  analyses: Record<string, Analysis>;
  plain: Blob | null;
  output: Blob | null;
  photoWindow?: Rect | null;
  frame?: FrameCall | null;
  /** A crop corner lies outside the photo, so part of the output repeats the photo's edge pixels. */
  cropReview?: boolean;
  censorReview?: boolean;
  censor?: CensorEdit & {
    key: string;
    thumb?: { key: string; blob: Blob };
    geometry?: number[];
    scene?: Blob;
    carried?: boolean;
  } | null;
  geometry?: number[];
  /** Pixel size of `output`, and the white balance applied to it; both let the save render the crop again at full size. */
  size?: Size | null;
  gain?: GainGrid | null;
  signature: { key: string; blob: Blob } | null;
  inkChecked?: string;
  renderedKey: string;
  error: string;
  skipped?: OptionalStep[];
  upscaleDue?: boolean;
};

export type Stage = "load" | "decode" | "detect" | "crop" | "upscale" | "denoise" | "balance" | "sharpen" | "beauty" | "encode" | "save";
export type Download = { file: string; loaded: number; total: number | null };
export type StageProgress = { stage: Stage; fraction: number; download?: Download };
export type Timings = Partial<Record<Stage, number>>;

export type ProcessInput = { id: string; original: Blob; settings: Settings; formatChosen: boolean; analyses: Record<string, Analysis>; background?: boolean };
export type ProcessResult = { format: Format; analyses: Record<string, Analysis>; plain: Blob | null; output: Blob | null; thumb: Blob | null; photoWindow: Rect | null; frame: FrameCall | null; gain: GainGrid | null; size: Size | null; geometry: number[] | null; cropReview: boolean; skipped: OptionalStep[]; timings: Timings; upscaleDue?: boolean };
export type FullSizeInput = { original: Blob; geometry: number[]; size: Size; gain: GainGrid | null; enhance: boolean; beauty: boolean; colorSpace: PredefinedColorSpace };
export type LiveResult = { quad: Quad | null; prints?: Quad[]; format?: Format; imageSize: Size; ms: number };

export type SignatureLayer = { blob: Blob; width: number; height: number; coverage: number };

export type EngineRequest =
  | { id: number; type: "signature"; image: Blob }
  | { id: number; type: "process"; input: ProcessInput }
  | { id: number; type: "full"; input: FullSizeInput }
  | { id: number; type: "live"; frame: ImageBitmap; mode?: Format }
  | { id: number; type: "warm"; mode?: Format }
  | { id: number; type: "cancel" };

export type EngineResponse =
  | { id: number; progress: StageProgress }
  | { id: number; result: unknown }
  | { id: number; error: string; fault?: ModelFault };

export const DEFAULT_SETTINGS: Settings = { format: "cheki", chekiType: "auto", quad: null, turns: 0, upright: true, photoOnly: false, enhance: true, beauty: false, upscale: true, foil: "none" };

export const analysisKey = ({ format, chekiType }: Settings) => format === "cheki" ? `cheki:${chekiType}` : format;

/** Bump when rendered pixels change: saved photos re-render in the background. Censor review follows the crop, not this. */
const PIPELINE_VERSION = 9;

export const renderKey = ({ foil: _, ...settings }: Settings) => JSON.stringify({ ...settings, innerGeometry: "pose", printGeometry: 2, pipeline: PIPELINE_VERSION });

export const signatureKey = ({ format, chekiType, quad, turns, photoOnly, upright = false }: Settings) => JSON.stringify([format, chekiType, quad, turns, photoOnly, upright]);

function savedSignatureKey(key: string) {
  try {
    const parsed = JSON.parse(key);
    return Array.isArray(parsed) ? JSON.stringify(parsed.length === 5 ? [...parsed, false] : parsed) : signatureKey(parsed);
  } catch {
    return null;
  }
}

export function signatureOf({ signature, renderedKey }: Photo) {
  const key = savedSignatureKey(renderedKey);
  return key && signature && savedSignatureKey(signature.key) === key ? signature.blob : null;
}

export function censorOf({ censor, renderedKey }: Photo) {
  const key = savedSignatureKey(renderedKey);
  return key && censor && savedSignatureKey(censor.key) === key ? censor : null;
}

export const CENSOR_REVIEW = "Review censor for this crop before saving.";

export const censorNeedsReview = (photo: Photo) => !!photo.censorReview || !!photo.censor && !censorOf(photo);

export function photoState(photo: Photo): "error" | "pending" | "corners" | "ready" {
  if (photo.error) return "error";
  if (photo.renderedKey !== renderKey(photo.settings)) return "pending";
  return photo.output ? "ready" : "corners";
}
