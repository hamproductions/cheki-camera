import type { Quad } from "../../src/imaging/geometry";
import { Analysis, analysisKey, DEFAULT_SETTINGS, Photo, renderKey, Settings, signatureKey } from "../../src/types";
import type { Pictures, Shape } from "./images";

export const MODES = { demo: "Demo", worst: "Worst case", empty: "Empty", one: "One", failed: "Failed", many: "1,000", geometry: "Geometry edges" };
export type Mode = keyof typeof MODES;

type Outcome = "ready" | "corners" | "error" | "held";
type Spec = { shape: Shape; outcome?: Outcome; settings?: Partial<Settings>; itemType?: string; signed?: boolean; window?: boolean; alternatives?: boolean };

export const ERROR_PREFIX = "qa-error-";
export const HELD_PREFIX = "qa-held-";

export const ERRORS: Record<string, string> = {
  [`${ERROR_PREFIX}short`]: "This browser can't open that image format. Try a JPEG or PNG.",
  [`${ERROR_PREFIX}long`]: "no available backend found. ERR: [webgpu] Error: Failed to get GPU adapter. You may need to enable flag \"--enable-unsafe-webgpu\" if you are using Chrome., [wasm] TypeError: Failed to fetch dynamically imported module: http://127.0.0.1:3201/onnxruntime/ort-wasm-simd-threaded.asyncify.mjs"
};

const demo: Spec[] = [
  { shape: "mini", itemType: "cheki_pin" },
  { shape: "wide", itemType: "cheki_2shot", settings: { chekiType: "wide" } },
  { shape: "mini", itemType: "cheki_pin", settings: { foil: "rainbow" } },
  { shape: "mini", itemType: "bromide", settings: { format: "bromide" } }
];

const worst: Spec[] = [
  { shape: "wide", itemType: "cheki_2shot", settings: { chekiType: "wide", turns: 1 } },
  { shape: "panorama", settings: { format: "free", enhance: false, foil: "prism" } },
  { shape: "tall", settings: { format: "free", foil: "etched" } },
  { shape: "mini", outcome: "corners" },
  { shape: "transparent", outcome: "corners" },
  { shape: "mini", itemType: "bromide", settings: { format: "bromide", beauty: true } },
  { shape: "mini", outcome: "error" },
  { shape: "transparent", outcome: "error" },
  { shape: "wide", outcome: "held" },
  { shape: "mini", itemType: "cheki_2shot", signed: true, settings: { foil: "galaxy" } }
];

const CYCLE: Shape[] = ["mini", "wide", "mini", "tall", "mini", "panorama"];

const SPECS: Record<Mode, Spec[]> = {
  demo,
  worst,
  empty: [],
  one: demo.slice(0, 1),
  failed: [{ shape: "transparent", outcome: "error" }],
  many: Array.from({ length: 1000 }, (_, index) => ({ shape: CYCLE[index % CYCLE.length], itemType: index % 2 ? "cheki_2shot" : "cheki_pin" })),
  geometry: [
    { shape: "mini", signed: true, settings: { quad: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }] } },
    { shape: "mini", window: false, settings: { foil: "rainbow" } },
    { shape: "mini", alternatives: true },
    { shape: "mixed", settings: { enhance: false, upscale: false } }
  ]
};

export function fixtures(mode: Mode, pictures: Pictures): Photo[] {
  const start = Date.UTC(2026, 11, 10, 3) * 1000;
  let errors = 0;
  return SPECS[mode].map(({ shape, outcome = "ready", settings: patch, itemType = null, signed, window = true, alternatives = false }, index) => {
    const picture = pictures[shape];
    const settings = { ...DEFAULT_SETTINGS, ...patch };
    const found = outcome === "corners" ? null : picture.quad;
    const others = picture.others ?? [picture.quad.map(({ x, y }) => ({ x: x * 0.8 + 4, y: y * 0.8 + 4 })) as Quad];
    const analysis: Analysis = {
      quad: settings.format === "free" ? null : found,
      candidates: settings.format === "free" || !found ? [] : alternatives ? [found] : [found, ...others],
      selectionCandidates: settings.format === "free" || !found ? [] : [found, ...others],
      kind: settings.format !== "cheki" ? "unknown" : shape === "wide" ? "wide" : "mini",
      oriented: !!found,
      itemType,
      imageSize: picture.size
    };
    const done = outcome === "ready" || outcome === "corners";
    const output = outcome === "ready" ? picture.output : null;
    const id = outcome === "error" ? `${ERROR_PREFIX}${mode === "failed" || errors++ ? "long" : "short"}` : outcome === "held" ? `${HELD_PREFIX}${index}` : `qa-${mode}-${index}`;
    return {
      id,
      createdAt: start + index * 1000,
      original: picture.original,
      thumb: picture.thumb,
      settings,
      formatChosen: settings.format !== "cheki",
      analyses: done ? { [analysisKey(settings)]: analysis } : {},
      plain: output,
      output,
      photoWindow: output && window ? picture.photoWindow : null,
      signature: signed ? { key: signatureKey(settings), blob: picture.signature } : null,
      renderedKey: done ? renderKey(settings) : "",
      error: ""
    };
  });
}
