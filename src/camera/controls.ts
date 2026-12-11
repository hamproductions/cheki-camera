import { sensorPoint } from "./mapping";

type Range = { min: number; max: number; step?: number };
type Capabilities = MediaTrackCapabilities & { zoom?: Range; focusMode?: string[]; exposureMode?: string[]; whiteBalanceMode?: string[] };

const REQUEST_MS = 1000;
const AUTOMATIC = ["focusMode", "exposureMode", "whiteBalanceMode"] as const;
const queues = new WeakMap<MediaStreamTrack, Promise<unknown>>();
const newest = new WeakMap<MediaStreamTrack, Map<string, MediaTrackConstraints>>();

export const capabilities = (track: MediaStreamTrack) => (track.getCapabilities?.() ?? {}) as Capabilities;

export const settled = (track: MediaStreamTrack) => queues.get(track) ?? Promise.resolve();

function answered(task: Promise<void>, kind: string) {
  let timer = 0;
  const expired = new Promise<never>((_, reject) => { timer = window.setTimeout(() => reject(new Error(`The camera didn't answer the ${kind} request`)), REQUEST_MS); });
  return Promise.race([task, expired]).finally(() => clearTimeout(timer));
}

function request(track: MediaStreamTrack, kind: string, constraints: MediaTrackConstraints) {
  const latest = newest.get(track) ?? new Map<string, MediaTrackConstraints>();
  newest.set(track, latest.set(kind, constraints));
  const result = settled(track).then(() => latest.get(kind) === constraints ? answered(track.applyConstraints(constraints), kind) : undefined);
  queues.set(track, result.catch(() => {}));
  return result;
}

export const applyAdvanced = (track: MediaStreamTrack, kind: string, settings: object) => request(track, kind, { advanced: [settings as MediaTrackConstraintSet] });

async function useLargestPicture(track: MediaStreamTrack) {
  const { width, height } = capabilities(track);
  if (!width?.max || !height?.max) return;
  const short = Math.min(width.max, height.max, Math.floor(Math.max(width.max, height.max) * 3 / 4));
  const long = Math.floor(short * 4 / 3);
  const current = track.getSettings();
  if (Math.max(current.width ?? 0, current.height ?? 0) >= long) return;
  await request(track, "size", { width: { ideal: long }, height: { ideal: short }, aspectRatio: { ideal: 4 / 3 } });
}

function continuous(track: MediaStreamTrack, names: readonly (typeof AUTOMATIC)[number][]) {
  const supported = capabilities(track);
  return Object.fromEntries(names.filter((name) => supported[name]?.includes("continuous")).map((name) => [name, "continuous"]));
}

async function useContinuousModes(track: MediaStreamTrack) {
  const wanted = continuous(track, AUTOMATIC);
  if (Object.keys(wanted).length) await applyAdvanced(track, "modes", wanted);
}

export async function useBestSettings(track: MediaStreamTrack) {
  await useLargestPicture(track).catch((error) => console.warn("Could not raise the camera resolution", error));
  await useContinuousModes(track).catch((error) => console.warn("Could not set continuous focus and exposure", error));
  console.info("[camera] track settings", JSON.stringify(track.getSettings()));
}

export const supportsPointFocus = (track: MediaStreamTrack) =>
  !!(navigator.mediaDevices.getSupportedConstraints() as { pointsOfInterest?: boolean }).pointsOfInterest
  && !!capabilities(track).focusMode?.includes("continuous");

function sensorRotation(track: MediaStreamTrack) {
  if (!/Android/.test(navigator.userAgent)) return 0;
  const angle = screen.orientation?.angle ?? 0;
  return track.getSettings().facingMode === "user" ? (270 + angle) % 360 : (450 - angle) % 360;
}

export const focusAt = (track: MediaStreamTrack, point: { x: number; y: number }) =>
  applyAdvanced(track, "focus", { pointsOfInterest: [sensorPoint(point, sensorRotation(track))], ...continuous(track, ["focusMode", "exposureMode"]) });
