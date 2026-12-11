import { sensorPoint } from "./mapping";

type Range = { min: number; max: number; step?: number };
type Capabilities = MediaTrackCapabilities & { zoom?: Range; focusMode?: string[]; exposureMode?: string[]; whiteBalanceMode?: string[] };

const queues = new WeakMap<MediaStreamTrack, Promise<unknown>>();
const AUTOMATIC = ["focusMode", "exposureMode", "whiteBalanceMode"] as const;

export const capabilities = (track: MediaStreamTrack) => (track.getCapabilities?.() ?? {}) as Capabilities;

export function applyAdvanced(track: MediaStreamTrack, settings: object) {
  const result = (queues.get(track) ?? Promise.resolve()).then(() => track.applyConstraints({ advanced: [settings as MediaTrackConstraintSet] }));
  queues.set(track, result.catch(() => {}));
  return result;
}

async function useLargestPicture(track: MediaStreamTrack) {
  const { width, height } = capabilities(track);
  if (!width?.max || !height?.max) return;
  const short = Math.min(width.max, height.max, Math.floor(Math.max(width.max, height.max) * 3 / 4));
  const long = Math.floor(short * 4 / 3);
  const current = track.getSettings();
  if (Math.max(current.width ?? 0, current.height ?? 0) >= long) return;
  await track.applyConstraints({ width: { ideal: long }, height: { ideal: short }, aspectRatio: { ideal: 4 / 3 } });
}

async function useContinuousModes(track: MediaStreamTrack) {
  const supported = capabilities(track);
  const wanted = AUTOMATIC.filter((name) => supported[name]?.includes("continuous"));
  if (wanted.length) await applyAdvanced(track, Object.fromEntries(wanted.map((name) => [name, "continuous"])));
}

export async function useBestSettings(track: MediaStreamTrack) {
  await useLargestPicture(track).catch((error) => console.warn("Could not raise the camera resolution", error));
  await useContinuousModes(track).catch((error) => console.warn("Could not set continuous focus and exposure", error));
  console.info("[camera] track settings", JSON.stringify(track.getSettings()));
}

export const supportsPointFocus = (track: MediaStreamTrack) =>
  !!(navigator.mediaDevices.getSupportedConstraints() as { pointsOfInterest?: boolean }).pointsOfInterest
  && !!capabilities(track).focusMode?.some((mode) => mode === "single-shot" || mode === "continuous");

function sensorRotation(track: MediaStreamTrack) {
  if (!/Android/.test(navigator.userAgent)) return 0;
  const angle = screen.orientation?.angle ?? 0;
  return track.getSettings().facingMode === "user" ? (270 + angle) % 360 : (450 - angle) % 360;
}

export function focusAt(track: MediaStreamTrack, point: { x: number; y: number }, preferred: "single-shot" | "continuous") {
  const modes = capabilities(track).focusMode ?? [];
  const focusMode = modes.includes(preferred) ? preferred : "continuous";
  return applyAdvanced(track, { pointsOfInterest: [sensorPoint(point, sensorRotation(track))], focusMode });
}
