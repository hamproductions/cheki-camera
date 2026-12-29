import type { SafeBase } from "../safeBase";
import { urlFor } from "../ui/dom";
import { loadImage } from "./canvas";
import { FoilPaint, glossPaints, inkPaints, satinPaints } from "./composition";
import { injectFoilCss, radialCss } from "./foilCss";
import { attachTilt, REST_LIGHT } from "./light";
import { FoilPattern, TEXTURE_SCALE } from "./patterns";
import { EDGES, FRESNEL_REST, hasFrame } from "./material";
import { FoilSurface, glossArea } from "./surface";

export type FoilOptions = { base: SafeBase; pattern: FoilPattern; surface?: FoilSurface; /** Keeps what the container shows until this can be drawn. */ over?: boolean };

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string) {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

export const hasInkFoil = ({ pattern, base }: FoilOptions) => pattern !== "none" && !!base.signature;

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
  const node = paint.texture ?? element("div", "foil-light");
  if (paint.texture) {
    node.className = "foil-layer";
    node.dataset.drift = String((1 - TEXTURE_SCALE) / TEXTURE_SCALE * paint.shift * 100);
  } else {
    node.style.background = radialCss(paint.stops);
  }
  node.style.mixBlendMode = paint.blend;
  node.style.opacity = String(paint.opacity);
  return node;
}

const percent = (value: number) => `${Math.max(0, value) * 100}%`;

export function buildFoilStage(options: FoilOptions, aspect: number) {
  const { image, signature } = options.base;
  const window = glossArea(options.surface);
  const imageUrl = urlFor(image);
  const inked = hasInkFoil(options);
  const lit = inked || !!window;
  /** Close enough for the screen, so that nearly all prints share the same few textures. */
  const shape = Math.round(aspect * 50) / 50;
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
  if (window && hasFrame(window)) {
    const [left, top, right, bottom] = [window.x, window.y, window.x + window.w, window.y + window.h].map(percent);
    const satin = element("div", "foil-gloss-frame");
    satin.style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${left} ${top}, ${right} ${top}, ${right} ${bottom}, ${left} ${bottom}, ${left} ${top})`;
    satin.append(...satinPaints().map(paintNode));
    card.append(satin);
  }
  if (window) {
    const gloss = element("div", "foil-gloss");
    gloss.style.clipPath = `inset(${[window.y, 1 - window.x - window.w, 1 - window.y - window.h, window.x].map(percent).join(" ")})`;
    gloss.style.opacity = String(FRESNEL_REST);
    gloss.append(...glossPaints(shape).map(paintNode));
    card.append(gloss);
  }
  if (window && hasFrame(window)) {
    const step = element("div", "foil-bevel");
    step.dataset.window = JSON.stringify(window);
    Object.assign(step.style, { left: percent(window.x), top: percent(window.y), width: percent(window.w), height: percent(window.h) });
    for (const edge of EDGES) for (const tone of ["rim", "shadow"]) {
      const line = element("span", "foil-edge");
      line.dataset.edge = edge;
      line.dataset.tone = tone;
      step.append(line);
    }
    card.append(step);
  }
  if (inked) {
    const ink = element("div", "foil-ink");
    setMask(ink, urlFor(signature!));
    ink.append(picture(imageUrl, "foil-base"), ...inkPaints(shape).map(paintNode));
    card.append(ink);
  }
  return stage;
}

export function mountFoilPreview(container: HTMLElement, options: FoilOptions) {
  injectFoilCss();
  const status = element("p", "foil-status");
  status.setAttribute("role", "status");
  status.textContent = "Preparing preview…";
  if (!options.over) container.replaceChildren(status);

  let mounted: HTMLElement = status;
  let detach: (() => void) | undefined;
  let disposed = false;

  loadImage(urlFor(options.base.image))
    .then((image) => {
      if (disposed) return;
      const stage = buildFoilStage(options, image.naturalWidth / image.naturalHeight);
      if (stage.tabIndex === 0) detach = attachTilt(stage, REST_LIGHT.x, REST_LIGHT.y);
      if (options.over) container.replaceChildren(stage);
      else mounted.replaceWith(stage);
      mounted = stage;
    })
    .catch((error) => {
      console.warn("Foil preview failed", error);
      if (disposed) return;
      if (options.over) container.replaceChildren(status);
      status.setAttribute("role", "alert");
      status.textContent = "Could not show this photo. Retake or choose it again.";
    });

  return () => {
    disposed = true;
    detach?.();
    mounted.remove();
  };
}
