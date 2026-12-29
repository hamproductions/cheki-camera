import { Quad, quadSides } from "./geometry";
import { PrintDetection } from "./printDetect";
import { PrintKind } from "./profiles";
import { RGBAImage, rotateQuarterTurns, warpQuad } from "./raster";
import { referenceDetect, referenceMargin, ReferenceCandidate } from "./referenceDetector";
import { quadContains, quadOverlap } from "./quadOverlap";
import { outputSize } from "./scan";
import { timed } from "../engine/progress";
import { modelError } from "../engine/errors";

let runtime: Promise<unknown> | undefined;

const OPENCV = "opencv/4.12.0-release.1/opencv";

async function instantiate(imports: WebAssembly.Imports) {
  const response = await fetch(`${OPENCV}.wasm`);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const streams = response.headers.get("Content-Type")?.startsWith("application/wasm");
  const { instance } = streams ? await WebAssembly.instantiateStreaming(response, imports) : await WebAssembly.instantiate(await response.arrayBuffer(), imports);
  return instance;
}

export function loadOpenCv(): Promise<unknown> {
  if (!runtime) runtime = timed("load", () => new Promise((resolve, reject) => {
    const fail = (file: string, error: unknown) => { runtime = undefined; reject(modelError("unavailable", file, error)); };
    /** Left to itself OpenCV waits forever when its WebAssembly can't be downloaded. */
    (window as unknown as { openCvOptions: unknown }).openCvOptions = {
      instantiateWasm: (imports: WebAssembly.Imports, receive: (instance: WebAssembly.Instance) => void) => {
        instantiate(imports).then(receive).catch((error) => fail(`${OPENCV}.wasm`, error));
        return {};
      }
    };
    const script = document.createElement("script");
    script.src = `${OPENCV}.js`;
    script.onload = () => {
      const cv = (window as unknown as { cv: { then?: (ready: (value: unknown) => void) => void } }).cv;
      if (cv.then) cv.then((value) => { delete (value as { then?: unknown }).then; resolve(value); });
      else resolve(cv);
    };
    script.onerror = () => fail(script.src, "script failed to load");
    document.head.appendChild(script);
  }));
  return runtime;
}

export async function detectOpenCvPrint(source: RGBAImage, kind: Exclude<PrintKind, "unknown"> = "mini"): Promise<PrintDetection & { candidates: Quad[]; selectionCandidates: Quad[] }> {
  const cv = await loadOpenCv();
  const canvas = document.createElement("canvas");
  canvas.width = source.width;
  canvas.height = source.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Couldn't show the photo. Close other tabs, then try again.");
  context.putImageData(new ImageData(new Uint8ClampedArray(source.data), source.width, source.height), 0, 0);
  const candidates: ReferenceCandidate[] = [];
  const normalized = referenceDetect(cv, canvas, kind, candidates);
  if (!normalized) return { status: "none", confidence: 0, quad: null, candidates: [], selectionCandidates: [], aspect: null, reason: "OpenCV found no print outline" };
  const quad = normalized.map((p) => ({ x: p.x * source.width, y: p.y * source.height })) as Quad;
  const sides = quadSides(quad);
  const width = (sides.top + sides.bottom) / 2, height = (sides.left + sides.right) / 2;
  const score = candidates.reduce((best, candidate) => Math.max(best, candidate.score), 0);
  const choices: Quad[] = [quad];
  for (const candidate of candidates.sort((a, b) => b.score - a.score)) {
    if (candidate.score < Math.max(.1, score * .45) || candidate.parts.frame < .4 || candidate.parts.sEdge < .65) continue;
    const next = candidate.quad.map((p) => ({ x: p.x * source.width, y: p.y * source.height })) as Quad;
    const sides = quadSides(next);
    const tolerance = Math.min(sides.top, sides.bottom, sides.left, sides.right) * .2;
    if (choices.some((choice) => quadContains(choice, next) || quadContains(next, choice) || quadOverlap(choice, next) > .45 || choice.every((p, i) => Math.hypot(p.x - next[i].x, p.y - next[i].y) < tolerance))) continue;
    choices.push(next);
    if (choices.length === 24) break;
  }
  const selectionCandidates = candidates.filter((candidate) => candidate.parts.frame >= .1 && candidate.parts.sEdge >= .4).map((candidate) => candidate.quad.map((p) => ({ x: p.x * source.width, y: p.y * source.height })) as Quad);
  return { status: "low-confidence", confidence: score, quad, candidates: choices, selectionCandidates, aspect: Math.max(width, height) / Math.min(width, height), reason: "Check that the four corners follow one print’s outer border" };
}

export async function scanOpenCvPrint(source: RGBAImage, kind: Exclude<PrintKind, "unknown"> = "mini") {
  const detection = await detectOpenCvPrint(source, kind);
  if (!detection.quad) return { detection, kind, print: null };
  return { detection, ...rectifyOpenCvQuad(source, detection.quad, kind) };
}

export function rectifyOpenCvQuad(source: RGBAImage, quad: Quad, preferredKind?: Exclude<PrintKind, "unknown">, oriented = false) {
  const { w, h, kind } = outputSize(quad, preferredKind, source);
  let print = warpQuad(source, quad, w, h);
  if (!print || oriented || kind === "unknown") return { kind, print };
  const gray = new Float32Array(source.width * source.height);
  for (let i = 0; i < gray.length; i++) gray[i] = .299 * source.data[i * 4] + .587 * source.data[i * 4 + 1] + .114 * source.data[i * 4 + 2];
  const normalized = quad.map((p) => ({ x: p.x / source.width, y: p.y / source.height })) as Quad;
  const margin = referenceMargin(gray, source.width, source.height, normalized, kind);
  const turns = { bottom: 0, top: 2, left: 3, right: 1 }[margin];
  if (turns) print = rotateQuarterTurns(print, turns);
  return { kind, print };
}
