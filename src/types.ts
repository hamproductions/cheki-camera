import type { CensorEdit, CensorStyle } from "./censor/types";
import type { FrameCall } from "./imaging/frameDecision";
import type { ModelFault, OptionalStep } from "./engine/errors";
import type { ChekiTypeSetting } from "./imaging/cropState";
import type { Quad } from "./imaging/geometry";
import type { Rect } from "./imaging/innerPhoto";
import type { PrintKind } from "./imaging/profiles";
import type { FoilPattern } from "./effects/patterns";
import type { FoilSurface } from "./effects/surface";
import type { Taken } from "./photoFile";

export type Format = "cheki" | "bromide" | "free";
export type Size = { width: number; height: number };
export type Area = Size & { x: number; y: number };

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
  /** The photo window inside `quad`, as the corner model saw it. */
  inner?: Quad | null;
  kind: PrintKind;
  oriented: boolean;
  confidence?: number;
  itemType: string | null;
  imageSize: Size;
  /** Missing in photos analysed before 0.7, when faces turned a print by other rules. They keep those, so that a stored print never turns by itself. */
  carefulTurns?: boolean;
  /** Missing in photos analysed before 0.8, for the same reason. */
  fourViews?: boolean;
  /** Missing in photos analysed before 0.9, for the same reason. */
  leaning?: boolean;
};

/** Stands for a tile that is still to be drawn. */
export const BLANK = new Blob([]);

export type Photo = {
  id: string;
  createdAt: number;
  original: Blob;
  thumb: Blob;
  settings: Settings;
  formatChosen: boolean;
  extracted?: boolean;
  /** A first look at the crop, shown until the exact one is there. */
  quick?: Blob;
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
  gain?: StoredGain | null;
  burst?: BurstFrame[];
  negative?: Negative | null;
  /** Names the version that was last saved (`looksKey`). */
  saved?: string;
  /** Changes with every write, which shows whether another window stored the photo since. */
  revision?: string;
  signature: { key: string; blob: Blob } | null;
  inkChecked?: string;
  renderedKey: string;
  error: string;
  skipped?: OptionalStep[];
  upscaleDue?: boolean;
  /** `crispKey` of the version whose stored crop is final: made again by the slower, cleaner filter where that applies. */
  crisp?: string;
};

export type Stage = "load" | "decode" | "detect" | "crop" | "upscale" | "denoise" | "balance" | "sharpen" | "beauty" | "encode" | "save";
export type Download = { file: string; loaded: number; total: number | null };
export type StageProgress = { stage: Stage; fraction: number; download?: Download; /** The corners, as soon as they are known. */ analyses?: Record<string, Analysis> };
export type Timings = Partial<Record<Stage, number>>;

export type ProcessInput = { id: string; original: Blob; settings: Settings; formatChosen: boolean; analyses: Record<string, Analysis>; background?: boolean; /** Small prints are enlarged right away instead of when there is time. */ enlarge?: boolean };
export type ProcessResult = { format: Format; analyses: Record<string, Analysis>; plain: Blob | null; output: Blob | null; thumb: Blob | null; photoWindow: Rect | null; frame: FrameCall | null; gain: StoredGain | null; size: Size | null; geometry: number[] | null; cropReview: boolean; skipped: OptionalStep[]; timings: Timings; upscaleDue?: boolean; /** The print was cleaned and enlarged, so its stored crop is final. */ enlarged?: boolean };
/** A white balance field as floats in a blob, so that opening the gallery doesn't load it for every photo. */
export type StoredGain = { cols: number; rows: number; data: Blob };
/** One more frame of the same shot, and the part of `original` it shows as x, y, width, height from 0 to 1. */
export type BurstFrame = { blob: Blob; area: number[] };
/** The burst averaged into one lossless picture of the print and a margin around it, at `x`, `y` of a photo of size `photo`. */
export type Negative = { blob: Blob; x: number; y: number; photo: Size };
export type MergeInput = { original: Blob; burst: BurstFrame[]; geometry: number[]; colorSpace: PredefinedColorSpace };
export type FullSizeInput = { original: Blob; burst: BurstFrame[]; negative: Negative | null; geometry: number[]; size: Size; gain: StoredGain | null; enhance: boolean; beauty: boolean; colorSpace: PredefinedColorSpace };
/** What one saved file is made of. `output` is the stored crop, for previews and for prints that have nothing larger. */
export type SaveInput = {
  key: string;
  full: FullSizeInput | null;
  output: Blob;
  /** Size of the stored crop when it should be replaced by a cleaner one made along the way. */
  look?: Size | null;
  preview: boolean;
  background?: boolean;
  /** Started when the save sheet opens, before anyone taps Save, so it may be given up. */
  cancellable?: boolean;
  /** The second try after the cleaning broke down: smaller tiles, no graphics chip, and the simple filter when that fails too. */
  careful?: boolean;
  /** Only `look` is wanted, no file. */
  lookOnly?: boolean;
  type: "image/png" | "image/jpeg";
  edit: CensorEdit | null;
  signature: Blob | null;
  surface: FoilSurface | null;
  taken: Taken | null;
  /** The print's real long side. */
  inches: number | null;
};
/** What the PNG needs besides the pixels of the finished picture. */
export type PngInput = Pick<SaveInput, "surface" | "signature" | "taken" | "inches">;
/** The file from the worker that writes, and the cleaner look from the one that cleans, which may follow later. */
export type WrittenPng = Omit<SavedFile, "blob" | "look"> & { blob: Blob };
/** Whether marks made on one still fit the other. The cleaner version of a crop has other pixels in the same places. */
export const sameCrop = (a: Photo, b: Photo) => a.renderedKey === b.renderedKey && (a.output === b.output || !!a.geometry && String(a.geometry) === String(b.geometry));

/** `reduced` means the full size could not be rendered on this device and the stored crop was used. */
export type SavedFile = { blob: Blob | null; reduced: boolean; rough?: boolean; look?: Look | null };
/** The stored crop and its thumbnail made again from the finished full size, which is cleaner than the first quick version. */
export type Look = { output: Blob; thumb: Blob };
export type LiveResult = { quad: Quad | null; prints?: Quad[]; format?: Format; imageSize: Size; ms: number };

export type SignatureLayer = { blob: Blob; width: number; height: number; coverage: number };

/** The pixels allowed on screen or in an export, as the worker made them. */
export type BaseParts = { image: Blob; signature: Blob | null; shield: Blob | null };
export type CarryInput = Pick<Photo, "censor" | "geometry" | "renderedKey">;

export type EngineRequest =
  | { id: number; type: "look"; original: Blob; sides: number[] }
  | { id: number; type: "develop"; file: File }
  | { id: number; type: "picture"; source: Blob; side: number }
  | { id: number; type: "effect"; photo: ImageBitmap; style: CensorStyle; strength: number }
  | { id: number; type: "base"; source: Blob; edit: CensorEdit | null; ink: Blob | null }
  | { id: number; type: "carry"; photo: CarryInput; result: Pick<ProcessResult, "geometry" | "output">; key: string }
  | { id: number; type: "signature"; image: Blob; window?: Rect | null; asked?: boolean }
  | { id: number; type: "process"; input: ProcessInput }
  /** With a `port` the finished rows go there while the rest is being made, and no file comes back. */
  | { id: number; type: "save"; input: SaveInput; port?: MessagePort; job?: number }
  /** `job` names it for `ink`, which brings its signature, and for `unwrite`, which gives it up even before its turn has come. */
  | { id: number; type: "write"; input: PngInput; port: MessagePort; job: number }
  | { id: number; type: "ink"; job: number; signature: Blob | null }
  | { id: number; type: "unwrite"; job: number }
  | { id: number; type: "release" }
  | { id: number; type: "merge"; input: MergeInput }
  | { id: number; type: "cut"; source: Blob | ImageBitmap; area: Area }
  | { id: number; type: "png"; frame: ImageBitmap }
  | { id: number; type: "live"; frame: ImageBitmap; mode?: Format; calm?: boolean }
  | { id: number; type: "quick"; frame: ImageBitmap; quad: Quad }
  | { id: number; type: "warm"; mode?: Format | "ink" }
  | { id: number; type: "cancel" }
  /** Gives up the job of that number, and only that one. */
  | { id: number; type: "stop" };

export type EngineResponse =
  | { id: number; progress: StageProgress }
  | { id: number; result: unknown }
  | { id: number; error: string; fault?: ModelFault };

export const DEFAULT_SETTINGS: Settings = { format: "cheki", chekiType: "auto", quad: null, turns: 0, upright: true, photoOnly: false, enhance: true, beauty: false, upscale: true, foil: "none" };

export const analysisKey = ({ format, chekiType }: Settings) => format === "cheki" ? `cheki:${chekiType}` : format;

/** Bump when rendered pixels change: saved photos re-render in the background. Censor review follows the crop, not this. */
const PIPELINE_VERSION = 11;

const renderKeys = new WeakMap<Settings, string>();

/** Settings are never changed in place, so every version is written out only once. */
export function renderKey(settings: Settings) {
  const known = renderKeys.get(settings);
  if (known) return known;
  const { foil: _, ...rest } = settings, key = JSON.stringify({ ...rest, innerGeometry: "pose", printGeometry: 2, pipeline: PIPELINE_VERSION });
  renderKeys.set(settings, key);
  return key;
}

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

export function censorOf({ censor, renderedKey }: Pick<Photo, "censor" | "renderedKey">) {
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
