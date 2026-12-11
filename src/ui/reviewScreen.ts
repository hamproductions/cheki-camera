import { store } from "../store";
import { Photo, photoState } from "../types";
import { attachCompare } from "./compare";
import { isBroken, probe } from "./decodable";
import { $, urlFor } from "./dom";
import { explain } from "./errors";
import { onPinch } from "./pinch";
import { createResultPreview } from "./resultPreview";
import { renderStage } from "./stages";
import { attachZoom } from "./zoom";

const SWIPE = 60;
const SWIPE_MS = 500;

export function createReviewScreen(onStep: (offset: number) => void, onChange: () => void) {
  const preview = createResultPreview($("result-preview"));
  const hero = $("hero");
  const pending = $<HTMLImageElement>("pending-image");
  const zoom = attachZoom(hero);
  onPinch($("filmstrip-row"), zoom.zoomBy);
  let shown: Photo | null = null;
  const compare = attachCompare($<HTMLButtonElement>("compare-viewer"), hero, () => shown?.original, { longPress: true });
  pending.addEventListener("error", () => { pending.hidden = true; });
  $("broken-delete").addEventListener("click", () => $("delete").click());
  let swipe: { x: number; y: number; at: number } | null = null;

  hero.addEventListener("pointerdown", (event) => {
    swipe = !event.isPrimary || hero.hasAttribute("data-zoomed") ? null : { x: event.clientX, y: event.clientY, at: event.timeStamp };
  });
  for (const type of ["pointercancel", "zoomtakeover"]) hero.addEventListener(type, () => { swipe = null; });
  hero.addEventListener("pointerup", (event) => {
    if (!swipe || !event.isPrimary) return;
    const dx = event.clientX - swipe.x;
    const dy = event.clientY - swipe.y;
    const quick = event.timeStamp - swipe.at < SWIPE_MS;
    swipe = null;
    if (quick && Math.abs(dx) > SWIPE && Math.abs(dx) > 2 * Math.abs(dy)) onStep(dx > 0 ? -1 : 1);
  });

  const renderHero = (photo: Photo) => {
    const state = photoState(photo);
    shown = photo;
    if (!photo.output) probe(photo.original, onChange);
    const broken = !photo.output && isBroken(photo.original);
    preview.show(photo);
    pending.hidden = !!photo.output || broken;
    if (!photo.output && !broken) {
      const url = urlFor(photo.original);
      if (pending.getAttribute("src") !== url) pending.src = url;
    }
    const message = broken ? "" : {
      error: explain(photo.error),
      pending: "",
      corners: "No print found. Set the corners by hand, or switch to Free.",
      ready: ""
    }[state];
    $("hero-broken").hidden = !broken;
    $("hero-card").hidden = !message;
    $("hero-message").textContent = message;
    $("retry").hidden = state !== "error";
    if (broken) $("hero-progress").hidden = true;
    else renderStage($("hero-progress"), photo);

    $("editor-status").textContent = state === "pending" && photo.output ? "Updating…" : "";
    return broken;
  };

  return {
    render: (photo: Photo) => {
      const photos = store.all();
      const index = photos.findIndex((p) => p.id === photo.id);
      $("counter").textContent = `${index + 1} / ${photos.length}`;
      $<HTMLButtonElement>("previous").disabled = index <= 0;
      $<HTMLButtonElement>("next").disabled = index + 1 >= photos.length;
      const broken = renderHero(photo);
      $<HTMLButtonElement>("mode-crop").disabled = broken;
      $<HTMLButtonElement>("mode-enhance").disabled = broken;
      $<HTMLButtonElement>("mode-ink").disabled = broken || photoState(photo) !== "ready";
      $<HTMLButtonElement>("mode-censor").disabled = broken || photoState(photo) !== "ready";
      $<HTMLButtonElement>("mode-save").disabled = broken;
      $<HTMLButtonElement>("compare-viewer").disabled = !photo.output;
      $("review-view").toggleAttribute("data-failed", !!photo.error);
    },
    hide: () => {
      compare.reset();
      preview.show(null);
    },
    reset: () => {
      compare.reset();
      zoom.reset();
    }
  };
}
