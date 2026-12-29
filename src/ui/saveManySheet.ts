import { saving, Saving } from "../saveMany";
import { store } from "../store";
import { $ } from "./dom";
import { nav, Page } from "./nav";

const element = $<HTMLDialogElement>("many-sheet");
const page: Page = { sheet: element, exit: () => { if (saving.state()?.phase === "done") saving.forget(); render(); } };

const count = ({ saved, before, total }: Saving) => `${saved + before} of ${total} saved`;

function notes(state: Saving) {
  const { phase, before, check, failed, reduced, rough, coarse, total, sharing, shared, downloaded } = state;
  return [
    phase !== "done" && !sharing && total > 1 && "Your browser may ask once if several downloads are fine. Allow it.",
    phase === "tap" && "Tap the button, then choose Save Images.",
    phase === "done" && shared > 0 && "The pictures are in Photos.",
    phase === "done" && downloaded > 0 && "The files went to your downloads.",
    phase === "done" && downloaded > 1 && "Fewer files there? Allow several downloads for this site in the browser, then save all again.",
    before > 0 && `${before} already saved and unchanged, so not saved again.`,
    check > 0 && `${check} left out: the crop or the censor needs a check first.`,
    failed > 0 && `${failed} left out: the file could not be made.`,
    reduced > 0 && `${reduced} at screen size only.`,
    coarse > 0 && `${coarse} at screen size only and with grain.`,
    rough > 0 && `${rough} saved with grain: cleaning failed. Save them again later.`
  ].filter((note): note is string => !!note);
}

function render() {
  const state = saving.state();
  if (state) {
    const { phase, total, saved, before, check, failed, group, prepared, sharing } = state;
    const waiting = phase === "tap", done = phase === "done";
    $("many-state").textContent = phase === "preparing" && sharing ? `Preparing ${Math.min(total, prepared + before + check + failed + 1)} of ${total}` : count(state);
    $("many-notes").replaceChildren(...notes(state).map((text) => Object.assign(document.createElement("p"), { textContent: text })));
    const bar = $<HTMLProgressElement>("many-progress");
    bar.value = total ? (sharing && phase === "preparing" ? prepared + before + check + failed : saved + before + check + failed) / total : 1;
    const go = $<HTMLButtonElement>("many-go");
    go.textContent = waiting ? (group === 1 ? "Save 1 to Photos" : `Save ${group} to Photos`) : done ? "Done" : "Saving…";
    go.disabled = !waiting && !done;
    $("many-again").hidden = !done || !(saved + before);
  }
  const loaded = !!store.all().length, interrupted = state || !loaded ? 0 : saving.interrupted();
  $("saving-banner").hidden = element.open || !state && !interrupted;
  $("saving-text").textContent = state ? count(state) : `Saving ${interrupted} photos was interrupted.`;
  $("saving-continue").textContent = state && state.phase !== "tap" ? "Details" : "Continue";
  $("saving-dismiss").hidden = !!state && (state.phase === "preparing" || state.phase === "saving");
}

function show() {
  nav.open(page);
  render();
}

/** One tap: saving starts at once, and the sheet shows how far it is and what could not be saved. */
export function saveMany(ids: string[]) {
  if (!ids.length) return;
  saving.start(ids);
  show();
}

export const saveAll = () => saveMany(store.all().map(({ id }) => id));

export function setUpSaveMany() {
  element.addEventListener("click", (event) => { if (event.target === element || (event.target as Element).closest("[data-close]")) nav.back(); });
  element.addEventListener("cancel", (event) => { event.preventDefault(); nav.back(); });
  $("many-go").addEventListener("click", () => { if (saving.state()?.phase === "tap") saving.proceed(); else nav.back(); });
  $("many-again").addEventListener("click", saving.again);
  $("saving-continue").addEventListener("click", async () => {
    if (saving.state()) saving.proceed();
    else await saving.resume();
    if (saving.state()) show();
  });
  $("saving-dismiss").addEventListener("click", saving.forget);
  saving.subscribe(render);
  store.subscribe(render);
  render();
}
