import { fullImageQuad } from "../imaging/chekiModel";
import type { ChekiTypeSetting } from "../imaging/cropState";
import { Quad } from "../imaging/geometry";
import { quadOverlap } from "../imaging/quadOverlap";
import { looks } from "../looks";
import { analysisKey, Format, Photo, photoState, Settings, Size } from "../types";
import { $, clearPicture, urlFor } from "./dom";
import { explain } from "./errors";
import { nav, Page } from "./nav";
import { createQuadEditor } from "./quadEditor";
import { sheet } from "./sheet";
import { renderStage } from "./stages";
import { attachZoom } from "./zoom";

type Change = (patch: Partial<Settings> | ((settings: Settings) => Partial<Settings>), formatChosen?: boolean) => void;

const FORMATS: Format[] = ["cheki", "bromide", "free"];
const INSET = 0.1;

const typeName = ({ format, chekiType }: Settings) => format === "bromide" ? "Print type: Bromide" : format === "free" ? "Print type: Free" : chekiType === "auto" ? "Print type: Cheki" : `Print type: Cheki ${chekiType[0].toUpperCase()}${chekiType.slice(1)}`;

const insetQuad = ({ width, height }: Size): Quad => [
  { x: width * INSET, y: height * INSET }, { x: width * (1 - INSET), y: height * INSET },
  { x: width * (1 - INSET), y: height * (1 - INSET) }, { x: width * INSET, y: height * (1 - INSET) }
];

function geometry(photo: Photo) {
  const { settings } = photo;
  const analysis = photo.analyses[analysisKey(settings)];
  if (!analysis) return null;
  const free = settings.format === "free";
  const detected = free ? fullImageQuad(analysis.imageSize) : analysis.quad ?? insetQuad(analysis.imageSize);
  const quad = settings.quad ?? detected;
  return { size: analysis.imageSize, quad, detected, candidates: free ? [] : analysis.selectionCandidates ?? analysis.candidates, prints: free ? [] : analysis.candidates };
}

const nextCandidate = ({ quad, candidates }: { quad: Quad; candidates: Quad[] }) => {
  const key = JSON.stringify(quad);
  const index = candidates.findIndex((candidate) => JSON.stringify(candidate) === key);
  const next = candidates[(index + 1) % candidates.length];
  return next && JSON.stringify(next) !== key ? next : null;
};

export function createCropScreen(current: () => Photo | null, change: Change, extract: (picked?: Quad[]) => void) {
  let owner = "";
  let selection = new Set<string>();
  let multiple: Quad[] = [];
  const chosen = () => multiple.filter((print) => selection.has(JSON.stringify(print)));
  const corners = createQuadEditor((quad) => change({ quad }, true));
  const zoom = attachZoom($("crop-stage"), { editing: true });
  const sizes = Array.from($("cheki-options").querySelectorAll<HTMLButtonElement>("[data-size]"));

  const typePage: Page = { sheet: sheet("type-sheet") };
  $("crop-type").addEventListener("click", () => nav.open(typePage));
  $("type-sheet").addEventListener("click", ({ target }) => { if ((target as Element).closest(".segmented button")) nav.back(); });
  for (const format of FORMATS) $(`format-${format}`).addEventListener("click", () => {
    if (current()?.settings.format !== format) change({ format, quad: null }, true);
  });
  $("crop-whole").addEventListener("click", () => change({ format: "free", quad: null }, true));
  for (const button of sizes) button.addEventListener("click", () => {
    const chekiType = button.dataset.size as ChekiTypeSetting;
    if (current()?.settings.chekiType !== chekiType) change({ chekiType, quad: null }, true);
  });
  $("use-selected").addEventListener("click", () => {
    const prints = chosen();
    if (prints.length === 1) change({ quad: prints[0] }, true);
    else if (prints.length) extract(prints);
  });
  $("extract-all").addEventListener("click", () => extract());
  $("rotate").addEventListener("click", () => change(({ turns }) => ({ turns: (turns + 1) % 4 })));
  $("auto-corners").addEventListener("click", () => {
    change({ quad: null });
    $("rotate").focus({ preventScroll: true });
  });
  $("photoOnly").addEventListener("click", () => change(({ photoOnly }) => ({ photoOnly: !photoOnly })));
  $("other-print").addEventListener("click", () => {
    const photo = current();
    const found = photo && geometry(photo);
    const quad = found && nextCandidate(found);
    if (quad) change({ quad }, true);
  });

  const render = (photo: Photo) => {
      const { settings } = photo;
      const state = photoState(photo);
      const found = geometry(photo);
      const picture = looks.of(photo, "source"), url = picture ? urlFor(picture) : "";
      multiple = !photo.extracted && found && found.prints.length > 1 ? found.prints : [];
      if (multiple.length && found && owner !== `${photo.id}:${analysisKey(settings)}`) {
        owner = `${photo.id}:${analysisKey(settings)}`;
        const closest = multiple.reduce((best, print) => quadOverlap(print, found.quad) > quadOverlap(best, found.quad) ? print : best);
        selection = new Set([JSON.stringify(closest)]);
      }
      const multi = multiple.length ? {
        prints: multiple,
        selected: (print: Quad) => selection.has(JSON.stringify(print)),
        toggle: (print: Quad) => {
          const key = JSON.stringify(print);
          if (!selection.delete(key)) selection.add(key);
          render(current() ?? photo);
        }
      } : undefined;
      corners.show(picture && found && { photo: photo.id, url, ...found, multi }, url);
      for (const id of ["corners-stage", "loupe"]) $(id).dataset.turns = String(settings.turns);

      for (const format of FORMATS) $(`format-${format}`).setAttribute("aria-pressed", String(settings.format === format));
      for (const button of sizes) button.setAttribute("aria-pressed", String(settings.chekiType === button.dataset.size));
      $("crop-type").firstElementChild!.textContent = typeName(settings);
      $("cheki-options").classList.toggle("invisible", settings.format !== "cheki");
      for (const part of document.querySelectorAll("#crop-view .stage, #crop-view .panel")) part.setAttribute("aria-busy", String(state === "pending"));
      const photoOnly = $<HTMLButtonElement>("photoOnly");
      photoOnly.classList.toggle("invisible", settings.format !== "cheki");
      photoOnly.setAttribute("aria-pressed", String(settings.photoOnly));
      $("auto-corners").classList.toggle("invisible", !settings.quad || !!found && JSON.stringify(found.quad) === JSON.stringify(found.detected));
      $("other-print").classList.toggle("invisible", !found || !nextCandidate(found) || !!multiple.length && found.candidates.every((candidate) => multiple.some((print) => JSON.stringify(print) === JSON.stringify(candidate))));

      const rotated = settings.turns ? `Result turned ${settings.turns * 90}°.` : "";

      $("crop-status").textContent = {
        error: explain(photo.error),
        pending: "",
        corners: "No print found. Drag the corners onto it, or use the whole photo.",
        ready: multiple.length ? "Tap prints to select them." : rotated
      }[state];
      $("crop-retry").hidden = state !== "error";
      $("crop-whole").hidden = state !== "corners";
      renderStage($("crop-progress"), photo);
      $("extract-row").hidden = !multiple.length;
      const use = $<HTMLButtonElement>("use-selected");
      use.textContent = `Use selected (${chosen().length})`;
      use.disabled = state === "pending" || !chosen().length;
      const all = $<HTMLButtonElement>("extract-all");
      all.disabled = state === "pending";
      all.textContent = `Extract all (${multiple.length})`;
  };

  return {
    open: () => {
      owner = "";
      clearPicture($("source-image"));
      zoom.reset();
    },
    render
  };
}
