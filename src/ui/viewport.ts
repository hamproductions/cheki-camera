const root = document.documentElement;
const typing = () => !!document.activeElement?.matches("input:not([type=range]):not([type=file]), textarea");

/**
 * Sizes the app to what is really visible. On iPhones a full-height page can reach behind Safari's floating toolbar,
 * and CSS can't tell. A zoomed page or an open keyboard would shrink the app, so both are left out.
 */
function fit() {
  const view = window.visualViewport;
  if (!view || Math.abs(view.scale - 1) > 0.01 || typing()) return;
  root.style.setProperty("--app-height", `${Math.round(view.height)}px`);
  root.style.setProperty("--covered", `${Math.max(0, Math.round(window.innerHeight - view.height - view.offsetTop))}px`);
}

export function setUpViewport() {
  fit();
  window.visualViewport?.addEventListener("resize", fit);
  window.addEventListener("resize", fit);
  window.addEventListener("pageshow", fit);
  document.addEventListener("focusout", () => setTimeout(fit, 300));
}
