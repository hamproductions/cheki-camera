import { endPreview, exportPhoto, exportPreview, shine } from "../exporting";
import { mayShowOriginal } from "../safeBase";
import { store } from "../store";
import { censorNeedsReview, censorOf, Photo, photoState, signatureOf } from "../types";
import { $, urlFor } from "./dom";
import { explain } from "./errors";
import { nav, Page } from "./nav";
import { saveAll } from "./saveManySheet";
import { attachZoom } from "./zoom";

function sheet(id: string) {
  const element = $<HTMLDialogElement>(id);
  element.addEventListener("click", (event) => {
    if (event.target === element || (event.target as Element).closest("[data-close]")) nav.back();
  });
  element.addEventListener("cancel", (event) => {
    event.preventDefault();
    nav.back();
  });
  return element;
}

let confirmed: (() => void) | null = null;
const confirmPage: Page = { sheet: sheet("confirm-sheet") };
$("confirm-yes").addEventListener("click", async () => {
  const run = confirmed;
  confirmed = null;
  await nav.back();
  run?.();
});

export function confirmDelete(title: string, run: () => void) {
  $("confirm-title").textContent = title;
  confirmed = run;
  nav.open(confirmPage);
}

const historyPage: Page = { sheet: sheet("history-sheet") };
$("history-menu").addEventListener("click", () => nav.open(historyPage));
for (const [row, control] of [["history-undo", "undo"], ["history-revert", "cancel"]]) $(row).addEventListener("click", async () => {
  await nav.back();
  $(control).click();
});

type Actions = { censor: () => void; corners: () => void; free: () => void };

export function createSaveSheet(current: () => Photo | null, actions: Actions) {
  const zoom = attachZoom($("save-zoom"));
  let generation = 0;
  /** The photo being saved from this sheet, whose progress the button shows. */
  let saving = "";
  let shown = "", around = "";
  let previewUrl = "";
  const releasePreview = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = "";
    $("save-preview").removeAttribute("src");
  };

  const render = () => {
    const photo = current();
    if (!photo || !$<HTMLDialogElement>("save-sheet").open && !$<HTMLDialogElement>("formats-sheet").open) return;
    const ready = photoState(photo) === "ready";
    const needsReview = censorNeedsReview(photo);
    const censor = censorOf(photo);
    $<HTMLButtonElement>("export-all").disabled = !store.all().some((other) => photoState(other) === "ready");
    const rest = JSON.stringify([photo.id, photo.renderedKey, censor && [urlFor(censor.mask), censor.style, censor.strength, censor.emoji], ready, needsReview, shine.get(), !!signatureOf(photo)]), key = `${photo.output && urlFor(photo.output)}|${rest}`;
    if (key === shown) return;
    if (saving !== photo.id) $("export-png").textContent = "Save photo";
    /** When only the pixels got cleaner, the old preview stays until the new one is there. */
    const over = ready && rest === around;
    shown = key;
    around = rest;
    const preview = $<HTMLImageElement>("save-preview");
    const own = ++generation;
    if (!over) {
      preview.hidden = true;
      releasePreview();
    }
    const state = photoState(photo);
    const stuck = state === "corners" || state === "error";
    $("save-censor-state").textContent = state === "corners" ? "No print found. Set the corners first."
      : state === "error" ? explain(photo.error)
        : !ready ? "Finish processing first." : needsReview ? "Review censor for this crop before saving." : censor ? "Censor on: faces and marked areas are hidden" : "Censor off";
    for (const id of ["export-png", "save-censor", "save-formats"]) $(id).hidden = stuck;
    $("save-corners").hidden = $("save-free").hidden = state !== "corners";
    $("save-original").hidden = !stuck;
    if (stuck && mayShowOriginal(photo)) {
      preview.src = urlFor(photo.original);
      preview.hidden = false;
    }
    $<HTMLButtonElement>("save-censor").disabled = !ready;
    $("save-censor").textContent = censor ? "Edit censor" : "Censor before saving";
    const show = (blob: Blob) => {
      if (own !== generation) return;
      releasePreview();
      preview.src = previewUrl = URL.createObjectURL(blob);
      preview.hidden = false;
    };
    if (ready && !needsReview) exportPreview(photo).then(show).catch((error) => {
      console.warn("Could not preview the export", error);
      if (own === generation) $("save-censor-state").textContent = "Preview failed. Reopen Censor before saving.";
    });
    $("save-shine").setAttribute("aria-checked", String(shine.get()));
    for (const kind of ["jpeg", "png"]) $<HTMLButtonElement>(`export-${kind}`).disabled = !ready || needsReview;
  };

  const page: Page = { sheet: sheet("save-sheet"), enter: () => { shown = around = ""; zoom.reset(); render(); }, resume: render, exit: () => { generation++; releasePreview(); endPreview(); } };
  const formats: Page = { sheet: sheet("formats-sheet"), enter: render };

  $("save-censor").addEventListener("click", actions.censor);
  $("save-corners").addEventListener("click", actions.corners);
  $("save-free").addEventListener("click", actions.free);
  $("save-original").addEventListener("click", () => {
    const photo = current();
    if (photo) exportPhoto(photo, "original");
  });
  $("save-formats").addEventListener("click", () => nav.open(formats));
  $("export-all").addEventListener("click", async () => {
    await nav.back();
    saveAll();
  });
  $("save-shine").addEventListener("click", () => {
    shine.set(!shine.get());
    render();
  });
  for (const kind of ["jpeg", "png", "original"] as const) $(`export-${kind}`).addEventListener("click", () => {
    const photo = current();
    if (!photo) return;
    if (kind !== "png") return void exportPhoto(photo, kind);
    const { id } = photo, button = $("export-png");
    if (saving === id) return;
    saving = id;
    const shows = () => saving === id && current()?.id === id;
    exportPhoto(photo, kind, (share) => { if (shows()) button.textContent = `Saving… ${Math.round(share * 100)}%`; }).finally(() => {
      if (shows()) button.textContent = "Save photo";
      if (saving === id) saving = "";
    });
  });

  return { open: () => nav.open(page), render };
}
