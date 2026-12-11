import { GradientStops } from "./light";
import { RIM_ALPHA, STEP_SHADOW_ALPHA } from "./material";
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
.foil-ink > *, .foil-gloss > *, .foil-gloss-frame > * { position: absolute; inset: 0; width: 100%; height: 100%; }
.foil-gloss { will-change: opacity; }
.foil-card > .foil-bevel { inset: auto; }
.foil-edge { position: absolute; opacity: 0; will-change: opacity; }
.foil-edge[data-tone="rim"] { background: rgba(255, 255, 255, ${RIM_ALPHA}); }
.foil-edge[data-edge="top"], .foil-edge[data-edge="bottom"] { left: 0; right: 0; height: 2px; }
.foil-edge[data-edge="left"], .foil-edge[data-edge="right"] { top: 0; bottom: 0; width: 2px; }
.foil-edge[data-edge="top"] { top: 0; }
.foil-edge[data-edge="bottom"] { bottom: 0; }
.foil-edge[data-edge="left"] { left: 0; }
.foil-edge[data-edge="right"] { right: 0; }
.foil-edge[data-tone="shadow"][data-edge="top"], .foil-edge[data-tone="shadow"][data-edge="bottom"] { height: 3px; }
.foil-edge[data-tone="shadow"][data-edge="left"], .foil-edge[data-tone="shadow"][data-edge="right"] { width: 3px; }
.foil-edge[data-tone="shadow"][data-edge="top"] { background: linear-gradient(rgba(0, 0, 0, ${STEP_SHADOW_ALPHA}), transparent); }
.foil-edge[data-tone="shadow"][data-edge="bottom"] { background: linear-gradient(transparent, rgba(0, 0, 0, ${STEP_SHADOW_ALPHA})); }
.foil-edge[data-tone="shadow"][data-edge="left"] { background: linear-gradient(90deg, rgba(0, 0, 0, ${STEP_SHADOW_ALPHA}), transparent); }
.foil-edge[data-tone="shadow"][data-edge="right"] { background: linear-gradient(90deg, transparent, rgba(0, 0, 0, ${STEP_SHADOW_ALPHA})); }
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
