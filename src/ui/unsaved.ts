import { addPhotos, FailedShot } from "../adding";
import { handOver } from "../handOver";
import { store } from "../store";
import { $ } from "./dom";
import { captures } from "./shots";

let shots: FailedShot[] = [];

function render() {
  $("unsaved").hidden = !shots.length;
  if (!shots.length) return;
  const count = shots.length === 1 ? "1 photo isn't saved" : `${shots.length} photos aren't saved`;
  $("unsaved-message").textContent = shots.some((shot) => shot.full) ? `${count}. Free up space, then try again.` : `${count} yet.`;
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
    for (const { original, format, quad } of retrying) keepUnsaved(await addPhotos([original], { format, quads: [quad] }));
  });
  $("unsaved-download").addEventListener("click", () => {
    const now = Date.now(), originals = [...new Set(shots.map((shot) => shot.original))];
    void handOver(originals.map((blob, i) => ({ blob, name: `cheki-unsaved-${now}-${i + 1}.jpg` })), false);
  });
  /** A shot exists nowhere else until it is written. */
  window.addEventListener("beforeunload", (event) => { if (shots.length || captures.get().count || store.writing()) event.preventDefault(); });
}
