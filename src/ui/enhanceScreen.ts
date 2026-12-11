import { Photo, photoState, Settings } from "../types";
import type { createCropScreen } from "./cropScreen";
import { attachCompare } from "./compare";
import { isBroken } from "./decodable";
import { $, urlFor } from "./dom";
import { explain } from "./errors";
import { createResultPreview } from "./resultPreview";
import { renderStage } from "./stages";
import { attachZoom } from "./zoom";

type Change = Parameters<typeof createCropScreen>[1];

const ENHANCERS = ["enhance", "beauty", "upscale"] as const;

export function createEnhanceScreen(current: () => Photo | null, change: Change) {
  const preview = createResultPreview($("enhance-preview"));
  const pending = $<HTMLImageElement>("enhance-pending");
  const zoom = attachZoom($("enhance-stage"));
  const compare = attachCompare($<HTMLButtonElement>("compare-enhance"), $("enhance-stage"), () => current()?.plain, { longPress: true });

  for (const name of ENHANCERS) $(name).addEventListener("click", () => change((settings: Settings) => ({ [name]: !settings[name] })));

  return {
    open: () => {
      zoom.reset();
      compare.reset();
    },
    render: (photo: Photo) => {
      if (!current()) return;
      const { settings } = photo;
      const state = photoState(photo);
      preview.show(photo);
      pending.hidden = !!photo.output || state === "error" || isBroken(photo.original);
      $<HTMLButtonElement>("compare-enhance").disabled = !photo.plain;
      renderStage($("enhance-progress"), photo);
      const original = photo.output ? null : urlFor(photo.original);
      if (original && pending.getAttribute("src") !== original) pending.src = original;
      for (const name of ENHANCERS) {
        const button = $<HTMLButtonElement>(name);
        button.setAttribute("aria-checked", String(settings[name] && (name === "enhance" || settings.enhance)));
        button.disabled = name !== "enhance" && !settings.enhance;
      }
      $("enhance-status").textContent = {
        error: explain(photo.error),
        pending: "",
        corners: "No print found. Set the corners under Crop.",
        ready: ""
      }[state];
      $("enhance-retry").hidden = state !== "error";
    },
    hide: () => {
      compare.reset();
      preview.show(null);
    }
  };
}
