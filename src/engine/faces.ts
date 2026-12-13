import type { FaceMarks } from "../imaging/faceOrientation";
import type { RGBAImage } from "../imaging/raster";
import { heldImage } from "./codec";
import { modelError } from "./errors";
import { timed } from "./progress";

type MpDetector = {
  detect: (image: ImageData) => { detections: { boundingBox?: { originX: number; originY: number; width: number; height: number }; categories: { score: number }[]; keypoints: { x: number; y: number }[] }[] };
};
type MpVision = {
  FilesetResolver: { forVisionTasks: (base: string) => Promise<unknown> };
  FaceDetector: { createFromOptions: (fileset: unknown, options: object) => Promise<MpDetector> };
};

const ASSET_BASE = "mediapipe";
const MIN_CONFIDENCE = 0.4;
const nativeImport = new Function("u", "return import(u)") as (u: string) => Promise<unknown>;

let detector: Promise<MpDetector> | null = null;

function getDetector() {
  return detector ??= timed("load", async () => {
    const { FaceDetector, FilesetResolver } = (await nativeImport(new URL(`${ASSET_BASE}/vision_bundle.mjs`, self.location.href).href)) as MpVision;
    return FaceDetector.createFromOptions(await FilesetResolver.forVisionTasks(ASSET_BASE), {
      baseOptions: { modelAssetPath: `${ASSET_BASE}/blaze_face_short_range.tflite`, delegate: "CPU" },
      runningMode: "IMAGE",
      minDetectionConfidence: MIN_CONFIDENCE
    });
  }).catch((error) => {
    detector = null;
    console.warn("Face detection unavailable", error);
    throw modelError("load", "blaze_face_short_range.tflite", error);
  });
}

export async function readFaces(image: RGBAImage): Promise<FaceMarks[]> {
  const { detections } = (await getDetector()).detect(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height));
  return detections.map(({ categories, keypoints: [right, left, , mouth] }) => ({ score: categories[0]?.score ?? 0, eyes: [right, left], mouth }));
}

export default {
  detect: async (uri: string) => {
    const image = heldImage(uri);
    const { detections } = (await getDetector()).detect(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height));
    return detections.flatMap(({ boundingBox }) => boundingBox ? [{ frame: { left: boundingBox.originX, top: boundingBox.originY, width: boundingBox.width, height: boundingBox.height } }] : []);
  }
};
