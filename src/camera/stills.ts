import { settled } from "./controls";

type Range = { min: number; max: number };
type PhotoCapabilities = { imageWidth?: Range; imageHeight?: Range; fillLightMode?: string[] };
type Capture = { takePhoto: (settings: object) => Promise<Blob>; getPhotoCapabilities: () => Promise<PhotoCapabilities> };

const TIMEOUT_MS = 10_000;

function inTime<T>(task: Promise<T>) {
  let timer = 0;
  const expired = new Promise<never>((_, reject) => { timer = window.setTimeout(() => reject(new Error("The camera took too long.")), TIMEOUT_MS); });
  return Promise.race([task, expired]).finally(() => clearTimeout(timer));
}

export type StillCamera = NonNullable<ReturnType<typeof createStillCamera>>;

export function createStillCamera(track: MediaStreamTrack) {
  const ImageCapture = (window as { ImageCapture?: new (track: MediaStreamTrack) => Capture }).ImageCapture;
  if (!ImageCapture) return null;
  const capture = new ImageCapture(track);
  const supported = capture.getPhotoCapabilities().then((found) => {
    console.info("[camera] photo capabilities", JSON.stringify(found, ["imageWidth", "imageHeight", "fillLightMode", "min", "max", "step", "redEyeReduction"]));
    return found;
  }).catch((error) => {
    console.warn("Could not read the photo capabilities", error);
    return null;
  });

  return {
    size: async () => {
      const found = await supported;
      return found?.imageWidth && found.imageHeight ? { width: found.imageWidth.max, height: found.imageHeight.max } : null;
    },
    take: async (flash: boolean) => {
      const asked = performance.now();
      const found = await supported;
      await settled(track);
      console.info(`[camera] ready for the photo after ${Math.round(performance.now() - asked)} ms`);
      const light = flash ? "flash" : "off";
      const settings = {
        ...(found?.imageWidth && { imageWidth: found.imageWidth.max }),
        ...(found?.imageHeight && { imageHeight: found.imageHeight.max }),
        ...(found?.fillLightMode?.includes(light) && { fillLightMode: light })
      };
      return inTime(capture.takePhoto(settings)).catch((error) => {
        console.warn("takePhoto rejected the settings, retrying with the camera defaults", error);
        return inTime(capture.takePhoto({}));
      });
    }
  };
}
