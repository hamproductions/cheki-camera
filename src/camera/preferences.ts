import type { Facing } from "./device";

export type CameraPreferences = { use: boolean; live: boolean; torch: boolean; deviceId: string | null; facing: Facing | null };

const KEY = "cheki-camera.camera";
const DEFAULTS: CameraPreferences = { use: true, live: true, torch: false, deviceId: null, facing: null };

export function loadCameraPreferences(): CameraPreferences {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return {
      use: saved.use !== false,
      live: saved.live !== false,
      torch: saved.torch === true,
      deviceId: typeof saved.deviceId === "string" ? saved.deviceId : null,
      facing: saved.facing === "user" || saved.facing === "environment" ? saved.facing : null
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveCameraPreferences(preferences: CameraPreferences) {
  try {
    localStorage.setItem(KEY, JSON.stringify(preferences));
  } catch (error) {
    console.warn("Could not save the camera preferences", error);
  }
}
