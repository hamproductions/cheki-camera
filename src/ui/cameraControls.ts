import type { CameraState } from "../camera/state";
import type { createCameraView } from "./cameraView";
import { $, errorText, notify } from "./dom";

export function bindCameraControls(camera: ReturnType<typeof createCameraView>) {
  const flash = $<HTMLButtonElement>("flash");
  const live = $<HTMLButtonElement>("live");
  const flip = $<HTMLButtonElement>("camera-switch");

  const toggle = (button: HTMLButtonElement, pressed: boolean, icon: string) => {
    button.setAttribute("aria-pressed", String(pressed));
    button.querySelector("use")!.setAttribute("href", `#i-${icon}-${pressed ? "on" : "off"}`);
  };

  const render = ({ status, torch, torchSupported, live: detecting, canSwitch, switching }: Readonly<CameraState>) => {
    const on = status === "on";
    flash.disabled = !on || !torchSupported;
    flash.setAttribute("aria-label", on && !torchSupported ? "Flash not supported by this camera" : "Flash");
    toggle(flash, torch, "flash");
    toggle(live, detecting, "detect");
    flip.disabled = !on || !canSwitch || switching;
  };
  const report = (error: unknown) => notify(errorText(error));

  flash.addEventListener("click", () => camera.setTorch(!camera.getState().torch).catch(report));
  live.addEventListener("click", () => camera.setLive(!camera.getState().live));
  flip.addEventListener("click", () => camera.switchCamera().catch(report));
  camera.subscribe(render);
  render(camera.getState());
}
