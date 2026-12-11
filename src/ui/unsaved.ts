import { addPhotos, FailedShot } from "../queue";
import { $, download } from "./dom";

let shots: FailedShot[] = [];

function render() {
  $("unsaved").hidden = !shots.length;
  if (!shots.length) return;
  const count = shots.length === 1 ? "1 shot is not saved." : `${shots.length} shots are not saved.`;
  $("unsaved-message").textContent = shots.some((shot) => shot.full) ? `${count} Storage is full.` : count;
}

export function keepUnsaved(failed: FailedShot[]) {
  shots = [...shots, ...failed];
  render();
}

export function setUpUnsaved() {
  $("unsaved-retry").addEventListener("click", async () => {
    const retrying = shots;
    shots = [];
    render();
    for (const { original, format, quad } of retrying) keepUnsaved(await addPhotos([original], format, [quad]));
  });
  $("unsaved-download").addEventListener("click", () => {
    new Set(shots.map((shot) => shot.original)).forEach((blob) => download(blob, `cheki-unsaved-${Date.now()}.jpg`));
  });
  window.addEventListener("beforeunload", (event) => { if (shots.length) event.preventDefault(); });
}
