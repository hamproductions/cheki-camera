import "../engine/shims";
import { dedupeFaces, Tile, tilesFor } from "./detections";
import type { Face, FaceRequest, FaceResponse } from "./types";

type MpDetection = {
  boundingBox?: { originX: number; originY: number; width: number; height: number };
  categories: { score: number }[];
};
type MpDetector = { detect: (image: ImageData) => { detections: MpDetection[] } };
type MpVision = {
  FilesetResolver: { forVisionTasks: (base: string) => Promise<unknown> };
  FaceDetector: { createFromOptions: (fileset: unknown, options: object) => Promise<MpDetector> };
};

const ASSET_BASE = "mediapipe";
const MIN_CONFIDENCE = 0.75;
const MAX_TILE_SIDE = 640;
const nativeImport = new Function("u", "return import(u)") as (u: string) => Promise<unknown>;
const send = (response: FaceResponse) => self.postMessage(response);

let detector: Promise<MpDetector> | null = null;

function getDetector() {
  return detector ??= (async () => {
    const { FaceDetector, FilesetResolver } = (await nativeImport(new URL(`${ASSET_BASE}/vision_bundle.mjs`, self.location.href).href)) as MpVision;
    return FaceDetector.createFromOptions(await FilesetResolver.forVisionTasks(ASSET_BASE), {
      baseOptions: { modelAssetPath: `${ASSET_BASE}/blaze_face_short_range.tflite`, delegate: "CPU" },
      runningMode: "IMAGE",
      minDetectionConfidence: MIN_CONFIDENCE
    });
  })().catch((error) => {
    detector = null;
    throw error;
  });
}

function detectTile(model: MpDetector, bitmap: ImageBitmap, tile: Tile): Face[] {
  const scale = Math.min(1, MAX_TILE_SIDE / Math.max(tile.w, tile.h));
  const width = Math.max(1, Math.round(tile.w * scale)), height = Math.max(1, Math.round(tile.h * scale));
  const context = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Couldn't show the photo. Close other tabs, then try again.");
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, tile.x, tile.y, tile.w, tile.h, 0, 0, width, height);
  return model.detect(context.getImageData(0, 0, width, height)).detections.flatMap(({ boundingBox, categories }) => boundingBox ? [{
    x: (tile.x + (boundingBox.originX / width) * tile.w) / bitmap.width,
    y: (tile.y + (boundingBox.originY / height) * tile.h) / bitmap.height,
    w: ((boundingBox.width / width) * tile.w) / bitmap.width,
    h: ((boundingBox.height / height) * tile.h) / bitmap.height,
    score: categories[0]?.score ?? 0
  }] : []);
}

async function detect({ id, image }: FaceRequest) {
  const model = await getDetector();
  const bitmap = await createImageBitmap(image, { imageOrientation: "from-image" });
  try {
    const tiles = tilesFor(bitmap.width, bitmap.height);
    const faces = tiles.flatMap((tile, i) => {
      const found = detectTile(model, bitmap, tile);
      send({ id, progress: (i + 1) / tiles.length });
      return found;
    });
    return dedupeFaces(faces);
  } finally {
    bitmap.close();
  }
}

let queue: Promise<void> = Promise.resolve();

self.addEventListener("message", ({ data }: MessageEvent<FaceRequest>) => {
  queue = queue.then(async () => {
    try {
      send({ id: data.id, faces: await detect(data) });
    } catch (error) {
      console.warn("Face detection failed", error);
      send({ id: data.id, error: error instanceof Error ? error.message : String(error) });
    }
  });
});
