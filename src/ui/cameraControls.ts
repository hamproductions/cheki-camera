import type { CameraState } from "../camera/state";
import type { createCameraView } from "./cameraView";
import { $, errorText, notify } from "./dom";

export function bindCameraControls(camera: ReturnType<typeof createCameraView>) {
  const flash = $<HTMLButtonElement>("flash");
  const live = $<HTMLButtonElement>("live"), use = $<HTMLButtonElement>("camera-use");
  const flip = $<HTMLButtonElement>("camera-switch");

  const render = ({ status, torch, torchSupported, live: detecting, canSwitch, switching }: Readonly<CameraState>) => {
    const on = status === "on";
    flash.hidden = !on || !torchSupported;
    flash.setAttribute("aria-pressed", String(torch));
    flash.querySelector("use")!.setAttribute("href", `#i-flash-${torch ? "on" : "off"}`);
    flip.hidden = !switching && (!on || !canSwitch);
    flip.disabled = switching;
    live.setAttribute("aria-checked", String(detecting));
    use.setAttribute("aria-checked", String(camera.wanted()));
  };
  const report = (error: unknown) => notify(errorText(error));

  flash.addEventListener("click", () => camera.setTorch(!camera.getState().torch).catch(report));
  live.addEventListener("click", () => camera.setLive(!camera.getState().live));
  use.addEventListener("click", () => {
    camera.use(!camera.wanted());
    render(camera.getState());
  });
  flip.addEventListener("click", () => camera.switchCamera().catch(report));
  camera.subscribe(render);
  render(camera.getState());
}
