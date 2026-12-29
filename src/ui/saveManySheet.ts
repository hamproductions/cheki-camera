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
    phase !== "done" && !sharing && total > 1 && "Your browser may ask to download multiple files. Tap Allow.",
    phase === "tap" && "Tap the button, then choose Save Images.",
    phase === "done" && shared > 0 && "Your photos are in the Photos app.",
    phase === "done" && downloaded > 0 && "The files are in your Downloads folder.",
    phase === "done" && downloaded > 1 && "Files missing? Allow multiple downloads for this site in your browser, then save all again.",
    before > 0 && `${before} skipped: already saved, no changes since.`,
    check > 0 && `${check} not saved: check the crop or the hidden areas first.`,
    failed > 0 && `${failed} couldn't be saved. Try again.`,
    reduced > 0 && `${reduced} saved at a reduced size.`,
    coarse > 0 && `${coarse} saved at a reduced size, with the grain left in.`,
    rough > 0 && `${rough} saved, but the grain couldn't be removed. Try saving again later.`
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
  $("saving-text").textContent = state ? count(state) : `Saving ${interrupted} photos was interrupted. Try again.`;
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
