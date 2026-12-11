import { Rect } from "../imaging/innerPhoto";
import type { SafeBase } from "../safeBase";
import { urlFor } from "../ui/dom";
import { loadImage } from "./canvas";
import { FoilPaint, glossPaints, inkPaints } from "./composition";
import { injectFoilCss, radialCss } from "./foilCss";
import { attachTilt, REST_LIGHT } from "./light";
import { FoilPattern } from "./patterns";
import { findPhotoWindow, FoilSurface } from "./surface";

export type FoilOptions = { base: SafeBase; pattern: FoilPattern; surface?: FoilSurface };

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string) {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

export const hasInkFoil = ({ pattern, base }: FoilOptions) => pattern !== "none" && !!base.signature;

export const photoGlossWindow = ({ base, pattern, surface }: FoilOptions) =>
  pattern === "none" ? Promise.resolve(null) : findPhotoWindow(urlFor(base.image), surface);

function setMask(node: HTMLElement, url: string) {
  node.style.setProperty("-webkit-mask-image", `url("${url}")`);
  node.style.setProperty("mask-image", `url("${url}")`);
}

function picture(url: string, className: string) {
  const image = element("img", className);
  image.setAttribute("src", url);
  image.setAttribute("alt", "");
  image.draggable = false;
  return image;
}

function paintNode(paint: FoilPaint) {
  const node = element("div", paint.texture ? "foil-layer" : "foil-light");
  if (paint.texture) {
    node.style.backgroundImage = `url("${paint.texture.toDataURL("image/png")}")`;
    node.style.setProperty("--foil-shift", String(paint.shift));
  } else {
    node.style.background = radialCss(paint.stops);
  }
  node.style.mixBlendMode = paint.blend;
  node.style.opacity = String(paint.opacity);
  return node;
}

const percent = (value: number) => `${Math.max(0, value) * 100}%`;

export function buildFoilStage(options: FoilOptions, aspect: number, window: Rect | null) {
  const { image, signature, shield } = options.base;
  const imageUrl = urlFor(image);
  const inked = hasInkFoil(options);
  const lit = inked || !!window;
  const stage = element("div", "foil-stage");
  stage.style.setProperty("--foil-ratio", String(aspect));
  const card = element("div", "foil-card");
  stage.append(card);
  card.append(picture(imageUrl, "foil-photo"));
  stage.setAttribute("role", lit ? "group" : "img");
  stage.setAttribute("aria-label", lit ? `Glossy photo${inked ? " with metallic ink" : ""}. Arrow keys move the light.` : "Photo preview");
  if (!lit) return stage;

  stage.tabIndex = 0;
  card.dataset.foil = "metallic";
  if (window) {
    const clip = `inset(${[window.y, 1 - window.x - window.w, 1 - window.y - window.h, window.x].map(percent).join(" ")})`;
    for (const paint of glossPaints(aspect)) {
      const gloss = paintNode(paint);
      gloss.dataset.material = "gloss";
      gloss.style.clipPath = clip;
      card.append(gloss);
    }
  }
  if (inked) {
    const ink = element("div", "foil-ink");
    setMask(ink, urlFor(signature!));
    ink.append(picture(imageUrl, "foil-base"), ...inkPaints(aspect).map(paintNode));
    card.append(ink);
  }
  if (shield) {
    const cover = picture(imageUrl, "foil-shield");
    setMask(cover, urlFor(shield));
    card.append(cover);
  }
  return stage;
}

export function mountFoilPreview(container: HTMLElement, options: FoilOptions) {
  injectFoilCss();
  const status = element("p", "foil-status");
  status.setAttribute("role", "status");
  status.textContent = "Preparing preview…";
  container.replaceChildren(status);

  let mounted: HTMLElement = status;
  let detach: (() => void) | undefined;
  let disposed = false;

  Promise.all([loadImage(urlFor(options.base.image)), photoGlossWindow(options)])
    .then(([image, window]) => {
      if (disposed) return;
      const stage = buildFoilStage(options, image.naturalWidth / image.naturalHeight, window);
      if (stage.tabIndex === 0) detach = attachTilt(stage, REST_LIGHT.x, REST_LIGHT.y);
      mounted.replaceWith(stage);
      mounted = stage;
    })
    .catch((error) => {
      console.warn("Foil preview failed", error);
      if (disposed) return;
      status.setAttribute("role", "alert");
      status.textContent = "Could not show this photo. Retake or choose it again.";
    });

  return () => {
    disposed = true;
    detach?.();
    mounted.remove();
  };
}
