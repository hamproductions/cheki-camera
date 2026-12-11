import { GradientStops } from "./light";
import { TEXTURE_SCALE } from "./patterns";

const stops = (list: GradientStops) => list.map(([offset, color]) => `${color} ${offset * 100}%`).join(",");
export const radialCss = (list: GradientStops) =>
  `radial-gradient(farthest-corner circle at calc(var(--foil-x) * 100%) calc(var(--foil-y) * 100%),${stops(list)})`;

export const FOIL_CSS = `
@property --foil-x { syntax: "<number>"; inherits: true; initial-value: 0.5; }
@property --foil-y { syntax: "<number>"; inherits: true; initial-value: 0.5; }
.foil-stage {
  width: min(100%, calc(var(--foil-max-height, 70vh) * var(--foil-ratio, 0.63)));
  margin-inline: auto;
  perspective: 900px;
  touch-action: pan-y;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  transition: --foil-x 300ms cubic-bezier(0.2, 0, 0, 1), --foil-y 300ms cubic-bezier(0.2, 0, 0, 1);
}
.foil-stage[data-active] { transition-duration: 80ms; transition-timing-function: ease-out; }
.foil-stage:focus-visible { outline: 2px solid currentColor; outline-offset: 4px; }
.foil-card {
  position: relative;
  width: 100%;
  aspect-ratio: var(--foil-ratio);
  overflow: hidden;
  border-radius: 3.5% / 2.2%;
  isolation: isolate;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
}
.foil-card[data-foil] {
  transform: rotateY(calc((var(--foil-x) - 0.5) * 16deg)) rotateX(calc((0.5 - var(--foil-y)) * 16deg));
}
.foil-card > * { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; pointer-events: none; }
.foil-ink { isolation: isolate; -webkit-mask-size: 100% 100%; mask-size: 100% 100%; }
.foil-shield { -webkit-mask-size: 100% 100%; mask-size: 100% 100%; }
.foil-ink > * { position: absolute; inset: 0; width: 100%; height: 100%; }
.foil-layer {
  background-size: ${TEXTURE_SCALE * 100}% ${TEXTURE_SCALE * 100}%;
  background-position:
    calc((0.5 + (var(--foil-x) - 0.5) * var(--foil-shift)) * 100%)
    calc((0.5 + (var(--foil-y) - 0.5) * var(--foil-shift)) * 100%);
}
.foil-status { margin: 0; padding: 24px 0; text-align: center; }
@media (prefers-reduced-motion: reduce) {
  .foil-stage { transition: none; }
  .foil-card[data-foil] { transform: none; }
}
`;

export function injectFoilCss() {
  if (document.getElementById("foil-css")) return;
  const style = document.createElement("style");
  style.id = "foil-css";
  style.textContent = FOIL_CSS;
  document.head.append(style);
}
