/**
 * Runs in the page before the app. It never asks the app anything: a clock that ticks as long as the page can answer
 * shows every stretch in which it can't, and each frame notes what somebody would see, once it was painted.
 */
(() => {
  if (window.top !== window) return;
  const now = () => performance.timeOrigin + performance.now();
  const record = window.__taps = { blocks: [], seen: [], frames: [], now };
  addEventListener("change", () => { record.chosen = now(); }, true);
  const pulse = new MessageChannel();
  let last = now();
  pulse.port1.onmessage = () => {
    const at = now();
    if (at - last > 40) record.blocks.push([last, at - last]);
    last = at;
    setTimeout(() => pulse.port2.postMessage(0), 5);
  };
  pulse.port2.postMessage(0);

  /** Looking must cost next to nothing, so everything that always exists is only searched for once. */
  const nodes = new Map();
  const q = (selector) => {
    const found = nodes.get(selector);
    if (found?.isConnected) return found;
    const e = document.querySelector(selector);
    if (e && /^#[\w-]+$/.test(selector)) nodes.set(selector, e);
    return e;
  };
  let screens = null, sheets = null;
  const text = (selector) => q(selector)?.textContent.trim().slice(0, 90) ?? "";
  const shows = (selector) => { const e = q(selector); return !!e && !e.hidden && !e.closest("[hidden]"); };
  const picture = (image) => image && !image.hidden && image.complete && image.naturalWidth ? image.currentSrc.slice(-12) : "";
  const look = () => ({
    screen: (screens ??= [...document.querySelectorAll(".screen")]).find((e) => !e.hidden)?.id ?? "",
    sheet: (sheets ??= [...document.querySelectorAll("dialog")]).find((e) => e.open)?.id ?? "",
    tiles: q("#photos-grid").childElementCount,
    badge: text("#review .badge"),
    shutter: !!q("#viewfinder")?.classList.contains("captured"),
    counter: text("#counter"),
    hero: picture(q("#pending-image")) || picture(q("#result-preview .foil-card img")),
    print: shows("#result-preview .foil-card"),
    working: shows("#hero-progress"),
    source: picture(q("#source-image")),
    corners: shows("#quad-overlay") ? q("#quad-outline")?.getAttribute("points") ?? "" : "",
    turns: q("#corners-stage")?.dataset.turns ?? "",
    type: text("#crop-type"),
    crop: text("#crop-status") + (shows("#crop-progress") ? "…" : ""),
    only: q("#photoOnly")?.getAttribute("aria-pressed") ?? "",
    beauty: q("#beauty")?.getAttribute("aria-checked") ?? "",
    before: q("#compare-viewer")?.getAttribute("aria-pressed") ?? "",
    save: text("#export-png") + (q("#export-png")?.disabled ? " (off)" : ""),
    line: text("#save-censor-state"),
    ink: text("#signature-status"),
    censor: shows("#censor-view") ? text("#censor-view p[role=status], #censor-view [role=status]") + !!q("#censor-view canvas") : "",
    toast: q("#toast")?.matches(":popover-open") ? text("#toast") : "",
    note: text("#hero-message") + text("[data-queue] p")
  });
  const painted = new MessageChannel();
  let known = "", waiting = null;
  painted.port1.onmessage = () => {
    if (waiting) record.seen.push([now(), waiting]);
    waiting = null;
  };
  const frame = () => {
    const state = look(), key = JSON.stringify(state);
    if (key !== known) {
      known = key;
      waiting = state;
      painted.port2.postMessage(0);
    }
    requestAnimationFrame(frame);
  };
  addEventListener("DOMContentLoaded", () => requestAnimationFrame(frame));

  /** Chrome also says which script held the page up. */
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (entry.duration > 60) record.frames.push([performance.timeOrigin + entry.startTime, Math.round(entry.duration), Math.round(entry.styleAndLayoutStart ? entry.startTime + entry.duration - entry.styleAndLayoutStart : 0), entry.scripts.map((s) => `${s.invoker} ${s.sourceFunctionName}@${s.sourceCharPosition} ${Math.round(s.duration)} ms`).slice(0, 4)]);
    }).observe({ type: "long-animation-frame", buffered: true });
  } catch {}
})();
