export type Facing = "user" | "environment";
export type CameraChoice = { deviceId?: string | null; facing?: Facing | null };

const PICTURE = { width: { ideal: 4032 }, height: { ideal: 3024 }, aspectRatio: { ideal: 4 / 3 } };
const GONE = ["OverconstrainedError", "NotFoundError"];

type TorchSet = MediaTrackConstraintSet & { torch: boolean };

const open = (camera: MediaTrackConstraints) => navigator.mediaDevices.getUserMedia({ audio: false, video: { ...PICTURE, zoom: true, ...camera } as MediaTrackConstraints });

export const stopStream = (stream: MediaStream) => stream.getTracks().forEach((track) => track.stop());

export const openExact = ({ deviceId, facing }: CameraChoice) => open(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { exact: facing ?? "environment" } });

export async function openPreferred({ deviceId, facing }: CameraChoice) {
  if (deviceId) {
    try {
      return await openExact({ deviceId });
    } catch (error) {
      if (!GONE.includes((error as Error).name)) throw error;
    }
  }
  return open({ facingMode: { ideal: facing ?? "environment" } });
}

export function describeTrack(track: MediaStreamTrack): { deviceId: string | null; facing: Facing | null } {
  const { deviceId, facingMode } = track.getSettings();
  return { deviceId: deviceId || null, facing: facingMode === "user" || facingMode === "environment" ? facingMode : null };
}

export async function listCameras() {
  const devices = await navigator.mediaDevices.enumerateDevices?.().catch(() => []) ?? [];
  return devices.filter((device) => device.kind === "videoinput" && device.deviceId).map((device) => device.deviceId);
}

export function nextCamera(cameras: string[], track: MediaStreamTrack): CameraChoice | null {
  const { deviceId, facing } = describeTrack(track);
  if (cameras.length > 1) {
    const index = cameras.indexOf(deviceId ?? "");
    return { deviceId: cameras[(index + 1) % cameras.length] };
  }
  if (cameras.length === 1 || !facing) return null;
  return { facing: facing === "user" ? "environment" : "user" };
}

export function supportsTorch(track: MediaStreamTrack) {
  const torch = (track.getCapabilities?.() as { torch?: boolean | boolean[] } | undefined)?.torch;
  return Array.isArray(torch) ? torch.includes(true) && torch.includes(false) : torch === true;
}

export const torchIsOn = (track: MediaStreamTrack) => (track.getSettings() as { torch?: boolean }).torch;

export async function applyTorch(track: MediaStreamTrack, enabled: boolean) {
  await track.applyConstraints({ ...track.getConstraints(), advanced: [{ torch: enabled } as TorchSet] });
  const actual = torchIsOn(track);
  if (actual !== undefined && actual !== enabled) throw new Error(`The camera didn't turn the flash ${enabled ? "on" : "off"}.`);
}
