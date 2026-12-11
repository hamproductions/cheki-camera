import { urlFor } from "./dom";

const TAP_MS = 300;
const HOLD_MS = 400;
const MOVE_SLOP = 8;
const KEY = "\\";

export function attachCompare(button: HTMLButtonElement, surface: HTMLElement, source: () => Blob | null | undefined, { longPress = false } = {}) {
  const image = new Image();
  const tag = document.createElement("span");
  image.className = "compare-image";
  image.alt = "Original photo";
  tag.className = "compare-tag";
  tag.textContent = "Original";
  image.hidden = tag.hidden = true;
  surface.firstElementChild!.append(image);
  surface.append(tag);

  const abort = new AbortController();
  const listen = { signal: abort.signal };
  let sticky = false;
  let held = false;
  let pressedAt = 0;
  let timer = 0;
  let from = { x: 0, y: 0 };

  const apply = () => {
    const blob = sticky || held ? source() : null;
    if (blob && image.getAttribute("src") !== urlFor(blob)) image.src = urlFor(blob);
    image.hidden = tag.hidden = !blob;
    button.setAttribute("aria-pressed", String(!!blob));
  };
  const hold = (value: boolean) => {
    held = value;
    apply();
  };
  const toggle = () => {
    sticky = !sticky;
    apply();
  };

  button.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    pressedAt = event.timeStamp;
    button.setPointerCapture(event.pointerId);
    hold(true);
  }, listen);
  button.addEventListener("pointerup", (event) => {
    if (!held) return;
    held = false;
    if (event.timeStamp - pressedAt < TAP_MS) toggle();
    else apply();
  }, listen);
  button.addEventListener("pointercancel", () => hold(false), listen);
  button.addEventListener("click", (event) => { if (!event.detail) toggle(); }, listen);
  button.addEventListener("contextmenu", (event) => event.preventDefault(), listen);

  if (longPress) {
    const release = () => {
      clearTimeout(timer);
      if (held) hold(false);
    };
    surface.addEventListener("pointerdown", (event) => {
      release();
      if (!event.isPrimary || event.button !== 0) return;
      from = { x: event.clientX, y: event.clientY };
      timer = window.setTimeout(() => hold(true), HOLD_MS);
    }, listen);
    surface.addEventListener("pointermove", (event) => {
      if (!held && Math.hypot(event.clientX - from.x, event.clientY - from.y) > MOVE_SLOP) clearTimeout(timer);
    }, listen);
    for (const type of ["pointerup", "pointercancel", "zoomtakeover"]) surface.addEventListener(type, release, listen);
    surface.addEventListener("contextmenu", (event) => event.preventDefault(), listen);
  }

  document.addEventListener("keydown", (event) => {
    if (event.key === KEY && !event.repeat && button.offsetParent) hold(true);
  }, listen);
  document.addEventListener("keyup", (event) => { if (event.key === KEY && held) hold(false); }, listen);

  return {
    reset: () => {
      clearTimeout(timer);
      sticky = held = false;
      apply();
    },
    destroy: () => abort.abort()
  };
}
