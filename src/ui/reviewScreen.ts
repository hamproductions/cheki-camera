import { cleanAgain, cleaningState, prepareFirst } from "../exporting";
import { mayShowOriginal, safeImage } from "../safeBase";
import { store } from "../store";
import { censorNeedsReview, Photo, photoState } from "../types";
import { attachCompare } from "./compare";
import { needsCropCheck } from "./cropCheck";
import { isBroken, probe } from "./decodable";
import { $, urlFor } from "./dom";
import { explain } from "./errors";
import { onPinch } from "./pinch";
import { createResultPreview } from "./resultPreview";
import { ensurePlain } from "./plainCrop";
import { renderStage } from "./stages";
import { attachZoom } from "./zoom";

const SWIPE = 60;
const SWIPE_MS = 500;
const SAVE_BLOCKED = "You can save when processing finishes.";
const SKIPPED = { upscale: "Upscale skipped: model unavailable.", type: "Item type check skipped: model unavailable.", both: "Upscale and item type check skipped: model unavailable.", grain: "Not enlarged, and the grain couldn't be removed." };

export function createReviewScreen(onStep: (offset: number) => void, onChange: () => void) {
  const preview = createResultPreview($("result-preview"));
  const hero = $("hero");
  const pending = $<HTMLImageElement>("pending-image");
  const zoom = attachZoom(hero);
  onPinch($("filmstrip-row"), zoom.zoomBy);
  let shown: Photo | null = null;
  const compare = attachCompare($<HTMLButtonElement>("compare-viewer"), hero, () => {
    const photo = shown && store.get(shown.id);
    if (photo && !photo.plain) ensurePlain(photo);
    return photo?.plain ? safeImage(photo, "plain") : null;
  }, { longPress: true, frame: () => $("result-preview").querySelector(".foil-card") });
  $("clean-again").addEventListener("click", cleanAgain);
  pending.addEventListener("error", () => { pending.hidden = true; });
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
    prepareFirst(photo.id);
    if (!photo.output) probe(photo.original, onChange);
    const broken = !photo.output && isBroken(photo.original);
    preview.show(photo);
    const review = state === "ready" && censorNeedsReview(photo);
    $("hero-review").hidden = !review;
    if (review) $("result-preview").hidden = true;
    const original = !photo.output && !broken && mayShowOriginal(photo);
    pending.hidden = !original;
    if (original) {
      const url = urlFor(photo.quick ?? photo.original);
      hero.toggleAttribute("data-quick", !!photo.quick);
      if (pending.getAttribute("src") !== url) pending.src = url;
    }
    const message = broken ? "" : {
      error: explain(photo.error),
      pending: "",
      corners: "No print found. Set the corners by hand, or use the whole photo.",
      ready: ""
    }[state];
    $("hero-broken").hidden = !broken;
    $("hero-card").hidden = !message;
    $("hero-message").textContent = message;
    $("retry").hidden = state !== "error";
    $("use-whole").hidden = state !== "corners";
    if (broken) $("hero-progress").hidden = true;
    else renderStage($("hero-progress"), photo, SAVE_BLOCKED);

    const skipped = state === "ready" || state === "corners" ? photo.skipped ?? [] : [];
    $("skipped").hidden = !skipped.length;
    const checkCrop = !skipped.length && needsCropCheck(photo);
    $("crop-check").hidden = !checkCrop;
    const grain = cleaningState(photo), cleaning = skipped.length || checkCrop && grain === "due" ? null : grain;
    $("cleaning").hidden = !cleaning || cleaning === "due" && !$("undo").hidden;
    $("clean-again").hidden = cleaning !== "failed";
    $("review-view").toggleAttribute("data-notice", !!skipped.length || checkCrop || cleaning === "failed");
    if (cleaning) $("cleaning-message").textContent = cleaning === "failed" ? "The grain couldn't be removed." : "Removing grain…";
    if (skipped.length) $("skipped-message").textContent = SKIPPED[skipped.includes("upscale") && grain === "failed" ? "grain" : skipped.length > 1 ? "both" : skipped[0]];
    return broken;
  };

  return {
    render: (photo: Photo) => {
      const photos = store.all();
      const index = photos.findIndex((p) => p.id === photo.id);
      $("counter").textContent = `${index + 1} / ${photos.length}`;
      $("filmstrip-row").hidden = photos.length < 2;
      $<HTMLButtonElement>("previous").disabled = index <= 0;
      $<HTMLButtonElement>("next").disabled = index + 1 >= photos.length;
      const broken = renderHero(photo);
      $<HTMLButtonElement>("mode-crop").disabled = broken;
      $<HTMLButtonElement>("mode-enhance").disabled = broken;
      $<HTMLButtonElement>("mode-ink").disabled = broken || photoState(photo) !== "ready";
      $<HTMLButtonElement>("mode-censor").disabled = broken || photoState(photo) !== "ready";
      const processing = !broken && photoState(photo) === "pending";
      const save = $<HTMLButtonElement>("mode-save");
      save.disabled = broken || processing;
      if (processing) save.setAttribute("aria-describedby", "hero-progress");
      else save.removeAttribute("aria-describedby");
      save.title = processing ? SAVE_BLOCKED : "";
      $<HTMLButtonElement>("compare-viewer").disabled = !photo.output;
      $("review-view").toggleAttribute("data-failed", !!photo.error);
      $("review-view").querySelector(".stage")!.setAttribute("aria-busy", String(processing));
      compare.refresh();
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
