import { GradientStops } from "./light";
import { TEXTURE_SCALE } from "./patterns";

const OFFSET = (1 - TEXTURE_SCALE) * 50;

const stops = (list: GradientStops) => list.map(([offset, color]) => `${color} ${offset * 100}%`).join(",");
export const radialCss = (list: GradientStops) => `radial-gradient(circle var(--light-r, 60vmin) at 50% 50%,${stops(list)})`;

export const FOIL_CSS = `
.foil-stage {
  width: min(100%, calc(var(--foil-max-height, 70vh) * var(--foil-ratio, 0.63)));
  margin-inline: auto;
  perspective: 900px;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
}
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
.foil-card[data-foil] { will-change: transform; }
.foil-card > * { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; pointer-events: none; }
.foil-ink { isolation: isolate; -webkit-mask-size: 100% 100%; mask-size: 100% 100%; }
.foil-shield { -webkit-mask-size: 100% 100%; mask-size: 100% 100%; }
.foil-ink > *, .foil-gloss > * { position: absolute; inset: 0; width: 100%; height: 100%; }
.foil-card .foil-light { inset: auto; left: -100%; top: -100%; width: 300%; height: 300%; will-change: transform; }
.foil-card .foil-layer { inset: auto; left: ${OFFSET}%; top: ${OFFSET}%; width: ${TEXTURE_SCALE * 100}%; height: ${TEXTURE_SCALE * 100}%; background-size: 100% 100%; will-change: transform; }
.foil-status { margin: 0; padding: 24px 0; text-align: center; }
@media (prefers-reduced-motion: reduce) {
  .foil-card[data-foil] { transform: none !important; }
}
`;

export function injectFoilCss() {
  if (document.getElementById("foil-css")) return;
  const style = document.createElement("style");
  style.id = "foil-css";
  style.textContent = FOIL_CSS;
  document.head.append(style);
}
