import { exportPhoto, exportPreview, exportZip } from "../exporting";
import { store } from "../store";
import { censorNeedsReview, censorOf, Photo, photoState } from "../types";
import { $, urlFor } from "./dom";
import { nav, Page } from "./nav";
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

export function createSaveSheet(current: () => Photo | null, onCensor: () => void) {
  const zoom = attachZoom($("save-zoom"));
  let generation = 0;
  let shown = "";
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
    $<HTMLButtonElement>("export-zip").disabled = !store.all().some((other) => photoState(other) === "ready");
    const key = JSON.stringify([photo.id, photo.renderedKey, photo.output && urlFor(photo.output), censor && [urlFor(censor.mask), censor.style, censor.strength], ready, needsReview]);
    if (key === shown) return;
    shown = key;
    const preview = $<HTMLImageElement>("save-preview");
    const own = ++generation;
    preview.hidden = true;
    releasePreview();
    $("save-censor-state").textContent = !ready ? "Finish processing first." : needsReview ? "Review censor for this crop before saving." : censor ? "Censor on: faces and marked areas are hidden" : "Censor off";
    $<HTMLButtonElement>("save-censor").disabled = !ready;
    $("save-censor").textContent = censor ? "Edit censor" : "Censor before saving";
    if (ready && !needsReview) exportPreview(photo, false).then((blob) => {
      if (own !== generation) return;
      releasePreview();
      preview.src = previewUrl = URL.createObjectURL(blob);
      preview.hidden = false;
    }).catch((error) => {
      console.warn("Could not preview the export", error);
      if (own === generation) $("save-censor-state").textContent = "Preview failed. Reopen Censor before saving.";
    });
    for (const kind of ["jpeg", "png", "foil-png"]) $<HTMLButtonElement>(`export-${kind}`).disabled = !ready || needsReview;
  };

  const page: Page = { sheet: sheet("save-sheet"), enter: () => { shown = ""; zoom.reset(); render(); }, resume: render, exit: releasePreview };
  const formats: Page = { sheet: sheet("formats-sheet"), enter: render };

  $("save-censor").addEventListener("click", onCensor);
  $("save-formats").addEventListener("click", () => nav.open(formats));
  $("export-zip").addEventListener("click", async () => {
    await nav.back();
    exportZip();
  });
  for (const kind of ["jpeg", "png", "original", "foil-png"] as const) $(`export-${kind}`).addEventListener("click", () => {
    const photo = current();
    if (photo) exportPhoto(photo, kind);
  });

  return { open: () => nav.open(page), render };
}
