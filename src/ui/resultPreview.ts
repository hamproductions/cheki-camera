import { mountFoilPreview } from "../effects/preview";
import { surfaceOf } from "../effects/surface";
import { processedPhoto } from "../processedPhoto";
import { CENSOR_REVIEW, censorNeedsReview, censorOf, Photo, signatureOf } from "../types";
import { errorText, notify, urlFor } from "./dom";

export function createResultPreview(host: HTMLElement) {
  let shown = "";
  let generation = 0;
  let cleanup: (() => void) | null = null;

  const reset = () => {
    generation++;
    cleanup?.();
    cleanup = null;
    shown = "";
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
      const signatureUrl = signature ? urlFor(signature) : null;
      const surface = surfaceOf(photo);
      const key = `${urlFor(photo.output)}|${signatureUrl}|${JSON.stringify(surface)}|${censor ? `${urlFor(censor.mask)}:${censor.style}:${censor.strength}` : ""}`;
      if (key === shown) return;
      reset();
      shown = key;
      const own = generation;
      processedPhoto(photo).then((image) => {
        if (own !== generation || !image) return;
        cleanup = mountFoilPreview(host, { imageUrl: urlFor(image), signatureUrl, pattern: "metallic", surface });
      }).catch((error) => {
        if (own === generation) notify(`Couldn't render this photo: ${errorText(error)}`);
      });
    }
  };
}
