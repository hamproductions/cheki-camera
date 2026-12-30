import { isSaved, shine } from "../exporting";
import { queue } from "../queue";
import { store } from "../store";
import { censoredThumb } from "../safeBase";
import { censorNeedsReview, censorOf, Photo, photoState } from "../types";
import { modelDownload } from "../offline";
import { $, urlFor } from "./dom";
import { captures } from "./shots";
import { downloadText } from "./stages";

const LABELS = { pending: "Waiting", corners: "Needs checking", error: "Failed", ready: "" };
const DESCRIPTIONS = { pending: "waiting to process", corners: "needs corners", error: "failed", ready: "ready" };
const SAVED = `<span class="photo-saved" aria-hidden="true"><svg class="icon"><use href="#i-check"/></svg></span>`;
const CHECK = `<span class="photo-check" aria-hidden="true"><svg class="icon"><use href="#i-check"/></svg></span>`;

/** Until there is a picture the last one stays, and a new tile stays empty. */
const setSource = (image: HTMLImageElement, blob: Blob) => {
  if (!blob.size) return;
  const url = urlFor(blob);
  if (image.getAttribute("src") !== url) image.src = url;
};

const sources = new WeakMap<HTMLImageElement, Photo>();

function showPhoto(image: HTMLImageElement, photo: Photo) {
  if (sources.get(image) === photo) return;
  sources.set(image, photo);
  const review = censorNeedsReview(photo) && photoState(photo) !== "pending";
  image.parentElement?.toggleAttribute("data-review", review);
  if (censorNeedsReview(photo)) { image.removeAttribute("src"); return; }
  if (!censorOf(photo)) return setSource(image, photo.thumb);
  image.removeAttribute("src");
  censoredThumb(photo).then((blob) => {
    if (sources.get(image) === photo) setSource(image, blob);
  }).catch((error) => {
    console.warn("Could not draw the thumbnail", error);
    const label = image.parentElement?.querySelector(".photo-label");
    if (label) label.textContent = "Failed";
  });
}

export function createPhotoList(list: HTMLElement, onSelect: (id: string) => void, mark: (button: HTMLButtonElement, id: string) => void) {
  const items = new Map<string, HTMLLIElement>();
  const drawn = new WeakMap<HTMLLIElement, { photo: Photo; index: number; shiny: boolean }>();

  const create = (id: string) => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    const image = document.createElement("img");
    const label = document.createElement("span");
    image.alt = "";
    image.loading = "lazy";
    image.decoding = "async";
    button.type = "button";
    button.className = "photo";
    label.className = "photo-label";
    button.append(image, label);
    button.insertAdjacentHTML("beforeend", CHECK + SAVED);
    button.addEventListener("click", () => onSelect(id));
    item.append(button);
    items.set(id, item);
    return item;
  };

  const draw = (item: HTMLLIElement, button: HTMLButtonElement, photo: Photo, index: number) => {
    const last = drawn.get(item), shiny = shine.get();
    if (last?.photo === photo && last.index === index && last.shiny === shiny) return;
    drawn.set(item, { photo, index, shiny });
    const [image, label] = button.children as unknown as [HTMLImageElement, HTMLSpanElement];
    const state = photoState(photo);
    showPhoto(image, photo);
    label.textContent = button.hasAttribute("data-review") ? "Check hidden areas" : LABELS[state];
    button.dataset.state = state;
    const describe = (saved: boolean) => {
      button.toggleAttribute("data-saved", saved);
      button.setAttribute("aria-label", `Photo ${index + 1}, ${button.hasAttribute("data-review") ? "hidden areas need checking" : saved ? "saved" : DESCRIPTIONS[state]}`);
    };
    describe(!!photo.saved && button.hasAttribute("data-saved"));
    if (photo.saved) isSaved(photo).then((saved) => { if (drawn.get(item)?.photo === photo) describe(saved); }, () => {});
  };

  const render = () => {
    const live = new Set(store.all().map((photo) => photo.id));
    items.forEach((item, id) => {
      if (live.has(id)) return;
      item.remove();
      items.delete(id);
    });
    store.all().forEach((photo, index) => {
      const item = items.get(photo.id) ?? create(photo.id);
      const button = item.firstElementChild as HTMLButtonElement;
      draw(item, button, photo, index);
      mark(button, photo.id);
      if (list.children[index] !== item) list.insertBefore(item, list.children[index] ?? null);
    });
  };

  store.subscribe(render);
  shine.subscribe(render);
  render();

  return {
    render,
    refresh: (id: string) => {
      const button = items.get(id)?.firstElementChild;
      if (button) mark(button as HTMLButtonElement, id);
    },
    reveal: (id: string, focus = false, block: ScrollLogicalPosition = "nearest") => requestAnimationFrame(() => {
      const item = items.get(id);
      item?.scrollIntoView({ block, inline: "center" });
      if (focus) item?.querySelector("button")?.focus({ preventScroll: true });
    })
  };
}

export function watchLatest() {
  const render = () => {
    const photos = store.all();
    const latest = photos[photos.length - 1];
    const { count, preview } = captures.get();
    const total = photos.length + count;
    const review = $<HTMLButtonElement>("review");
    const image = review.querySelector("img")!;
    review.hidden = !total;
    review.classList.toggle("capturing", !!count);
    review.toggleAttribute("aria-busy", !!count);
    $("review-empty").hidden = !!total;
    if (!total) return;
    if (preview) {
      sources.delete(image);
      image.parentElement?.removeAttribute("data-review");
      if (image.getAttribute("src") !== preview) image.src = preview;
    } else if (latest) showPhoto(image, latest);
    review.querySelector(".badge")!.textContent = String(total);
    review.setAttribute("aria-label", count ? `Saving photo. Review ${total} ${total === 1 ? "photo" : "photos"}` : `Review ${total} ${total === 1 ? "photo" : "photos"}`);
  };
  store.subscribe(render);
  captures.subscribe(render);
  render();
}

/** Long enough for a whole import to arrive, so that one number is read out and not every number on the way. */
const SAY_AFTER = 1000;

export function watchProgress() {
  let said = "", timer = 0, count = 0;
  /** What a screen reader hears of it: the start and the end. The text on the page changes with every step and megabyte. */
  const say = (text: string) => {
    if (text === said) return;
    said = text;
    clearTimeout(timer);
    timer = window.setTimeout(() => { $("queue-status").textContent = text; }, SAY_AFTER);
  };
  const render = () => {
    const progress = queue.progress();
    const download = progress?.download ? { done: progress.download.loaded, total: progress.download.total } : modelDownload.get();
    const failed = store.all().filter((photo) => photo.error).length;
    const queued = progress ? Math.max(progress.total, progress.done + store.all().filter((photo) => photoState(photo) === "pending").length) : 0;
    const batch = progress && queued > 1 ? `Processing ${progress.done + 1} of ${queued}` : "";
    const failure = failed ? `${failed} couldn't be processed. Open a photo to try again.` : "";
    const text = download ? downloadText(download)
      : progress ? `Processing ${progress.done + 1} of ${queued}: ${progress.phase.toLowerCase()}`
        : failure;
    const value = download ? download.total ? download.done / download.total : 0
      : progress ? (progress.done + progress.fraction) / queued : 0;
    const idle = !progress && !download;
    if (progress) {
      count = queued;
      say(`Processing ${count} ${count === 1 ? "photo" : "photos"}`);
    } else if (count && !queue.busy()) {
      say(failure || `${count} ${count === 1 ? "photo" : "photos"} ready`);
      count = 0;
    }
    document.querySelectorAll<HTMLElement>("[data-queue]").forEach((element) => {
      const viewer = !!element.closest("#review-view");
      const shown = viewer ? batch || (idle ? text : "") : text;
      element.hidden = !shown;
      element.toggleAttribute("data-idle", idle);
      element.querySelector("p")!.textContent = shown;
      const bar = element.querySelector("progress")!;
      bar.hidden = viewer || idle;
      bar.value = value;
    });
  };
  store.subscribe(render);
  queue.subscribe(render);
  modelDownload.subscribe(render);
  render();
}
