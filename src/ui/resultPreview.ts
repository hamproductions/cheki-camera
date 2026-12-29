import { mountFoilPreview } from "../effects/preview";
import { surfaceOf } from "../effects/surface";
import { safeBase } from "../safeBase";
import { CENSOR_REVIEW, censorNeedsReview, censorOf, Photo, signatureOf } from "../types";
import { errorText, notify, urlFor } from "./dom";

export function createResultPreview(host: HTMLElement) {
  let shown = "", around = "";
  let generation = 0;
  let cleanup: (() => void) | null = null;

  const reset = () => {
    generation++;
    cleanup?.();
    cleanup = null;
    shown = around = "";
    host.replaceChildren();
  };

  return {
    show: (photo: Photo | null) => {
      host.hidden = !photo?.output;
      if (!photo?.output) return reset();
      if (censorNeedsReview(photo)) {
        reset();
        host.textContent = CENSOR_REVIEW;
        return;
      }
      const signature = signatureOf(photo);
      const censor = censorOf(photo);
      const surface = surfaceOf(photo);
      const rest = `${photo.id}|${signature && urlFor(signature)}|${JSON.stringify(surface)}|${censor ? `${urlFor(censor.mask)}:${censor.style}:${censor.strength}:${censor.emoji ?? ""}` : ""}`;
      const key = `${urlFor(photo.output)}|${rest}`;
      if (key === shown) return;
      /** Only the pixels got cleaner: the old picture stays until the new one can be drawn. */
      const over = rest === around;
      if (!over) reset();
      shown = key;
      around = rest;
      const own = ++generation;
      safeBase(photo).then((base) => {
        if (own !== generation || !base) return;
        const before = cleanup, dispose = mountFoilPreview(host, { base, pattern: "metallic", surface, over });
        cleanup = () => { before?.(); dispose(); };
      }).catch((error) => {
        if (own === generation) notify(`Couldn't show this photo. Try again. (${errorText(error)})`);
      });
    }
  };
}
