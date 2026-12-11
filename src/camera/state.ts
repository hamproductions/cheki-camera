import type { Facing } from "./device";

export type CameraState = {
  status: "off" | "starting" | "on" | "error";
  error: string;
  live: boolean;
  liveStatus: "off" | "loading" | "paused" | "searching" | "found" | "failed";
  torch: boolean;
  torchSupported: boolean;
  canSwitch: boolean;
  switching: boolean;
  facing: Facing | null;
  deviceId: string | null;
};

export function createCameraState(live: boolean) {
  let state: Readonly<CameraState> = { status: "off", error: "", live, liveStatus: "off", torch: false, torchSupported: false, canSwitch: false, switching: false, facing: null, deviceId: null };
  const listeners = new Set<(state: Readonly<CameraState>) => void>();

  return {
    get: () => state,
    set: (patch: Partial<CameraState>) => {
      if (Object.entries(patch).every(([key, value]) => state[key as keyof CameraState] === value)) return;
      state = { ...state, ...patch };
      listeners.forEach((listener) => listener(state));
    },
    subscribe: (listener: (state: Readonly<CameraState>) => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    }
  };
}
