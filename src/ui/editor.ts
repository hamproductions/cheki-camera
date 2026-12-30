import { mountCensorEditor } from "../censor";
import { onCleaning } from "../exporting";
import { attention } from "../attention";
import { extractPrints } from "../extractPrints";
import { queue } from "../queue";
import { safeImage } from "../safeBase";
import { store } from "../store";
import { censorNeedsReview, censorOf, Photo, photoState, sameCrop, Settings } from "../types";
import { attachCompare } from "./compare";
import { markCropChecked } from "./cropCheck";
import { createCropScreen } from "./cropScreen";
import { $, errorText, notify } from "./dom";
import { createEnhanceScreen } from "./enhanceScreen";
import type { Quad } from "../imaging/geometry";
import { nav, Page } from "./nav";
import { createReviewScreen } from "./reviewScreen";
import { confirmDelete, createSaveSheet } from "./sheets";
import { sheet } from "./sheet";
import { createSignatureScreen } from "./signatureScreen";
import { FINISHING, whenReady } from "./whenReady";
import { createPhotoList } from "./strip";
import { attachZoom } from "./zoom";

type Initial = Pick<Photo, "settings" | "formatChosen" | "signature" | "censor" | "censorReview">;
type Opened = { id: string; /** Where it stands among the photos. */ index: number; initial: Initial; history: Initial[] };

const OPENING_CENSOR = `
<div class="editor">
  <header class="appbar">
    <div class="appbar-start"><button type="button" class="btn btn-text">Cancel</button></div>
    <h2 class="appbar-title">Censor</h2>
  </header>
  <div class="empty"><p role="status">Opening Censor…</p></div>
</div>
`;

export function createEditor(onClose: (id: string) => void) {
  let opened: Opened | null = null;
  let extracting = false;
  let commit = () => {};
  const initialOf = ({ settings, formatChosen, signature, censor, censorReview }: Photo): Initial => ({ settings, formatChosen, signature, censor, censorReview });
  /** Gives back how to forget it again, for a change that could not be stored. */
  const remember = (photo: Photo) => {
    const target = opened, before = initialOf(photo);
    if (target?.id !== photo.id) return () => {};
    target.history.push(before);
    return () => {
      target.history = target.history.filter((other) => other !== before);
      render();
    };
  };
  const current = () => opened && store.get(opened.id) || null;

  const save = async (id: string, patch: (photo: Photo) => Partial<Photo>) => {
    const writing = store.update(id, (photo) => {
      const next = patch(photo);
      return { error: "", ...(next.settings && photo.quick && { quick: undefined }), ...next };
    });
    void queue.run();
    try {
      await writing;
      return true;
    } catch (error) {
      notify(`Couldn't save to this device. Try again. (${errorText(error)})`);
      render();
      return false;
    }
  };

  const change = async (patch: Partial<Settings> | ((settings: Settings) => Partial<Settings>), formatChosen = false) => {
    const target = opened;
    if (!target) return;
    await save(target.id, (photo) => ({ settings: { ...photo.settings, ...(typeof patch === "function" ? patch(photo.settings) : patch) }, formatChosen: photo.formatChosen || formatChosen }));
  };

  const review = createReviewScreen((offset) => step(offset), () => render());
  const crop = createCropScreen(current, change, (picked) => extract(picked));
  const enhance = createEnhanceScreen(current, change);
  const signature = createSignatureScreen(remember);
  const useWhole = () => {
    const photo = current();
    if (!photo) return;
    remember(photo);
    save(photo.id, ({ settings }) => ({ settings: { ...settings, format: "free", quad: null }, formatChosen: true }));
  };
  $("use-whole").addEventListener("click", useWhole);
  const saveSheet = createSaveSheet(current, {
    censor: () => openCensor(true),
    corners: async () => {
      await nav.back();
      nav.open(cropPage, "crop-done");
    },
    free: async () => {
      await nav.back();
      useWhole();
    }
  });
  const filmstrip = createPhotoList($("strip"), (id) => select(id) && render(), (button, id) => button.setAttribute("aria-current", String(opened?.id === id)));

  function render() {
    const photo = current();
    if (!opened) return;
    if (!photo) return leave();
    const screen = nav.screen();
    if (screen === "crop-view") crop.render(photo);
    if (screen === "enhance-view") enhance.render(photo);
    saveSheet.render();
    if (screen !== "review-view") return;
    $("undo").hidden = $("cancel").hidden = !opened.history.length;
    review.render(photo);
    $("history-menu").hidden = !opened.history.length || !$("review-view").hasAttribute("data-notice");
  }

  let leaving = false;

  /** The open photo is gone: deleted, or never stored. The one that took its place follows. */
  function leave() {
    if (leaving || !opened) return;
    const all = store.all(), next = all[Math.min(opened.index, all.length - 1)];
    if (next && nav.screen() === "review-view") {
      review.hide();
      if (select(next.id)) render();
      return;
    }
    leaving = true;
    void nav.back().then(() => {
      leaving = false;
      render();
    });
  }

  function select(id: string) {
    const photo = store.get(id);
    if (!photo) return false;
    opened = { id, index: store.all().indexOf(photo), initial: initialOf(photo), history: [] };
    attention.view(id);
    review.reset();
    filmstrip.render();
    filmstrip.reveal(id);
    return true;
  }

  const viewer: Page = {
    screen: "review-view",
    enter: () => { render(); if (opened) filmstrip.reveal(opened.id); },
    resume: render,
    exit: () => {
      review.hide();
      if (opened) onClose(opened.id);
      opened = null;
      attention.view("");
    }
  };

  const open = (id: string) => {
    if (select(id)) nav.open(viewer, "done");
  };

  function step(offset: number) {
    const all = store.all();
    const next = all[all.findIndex((p) => p.id === opened?.id) + offset];
    if (next && select(next.id)) render();
  }

  const drafting = (screen: string, view: { open: () => void; hide?: () => void }): Page => {
    let start: Initial | null = null;
    let done = false;
    return {
      screen,
      enter: () => {
        const photo = current();
        if (!photo) return;
        start = initialOf(photo);
        done = false;
        commit = () => { done = true; };
        store.draft(photo.id);
        review.hide();
        view.open();
        render();
      },
      exit: () => {
        view.hide?.();
        const target = opened;
        const before = start;
        if (!target || !before) return;
        if (!done) {
          void store.discard(target.id).then(() => queue.run());
          return void queue.run();
        }
        const after = store.get(target.id);
        if (after && JSON.stringify(after.settings) !== JSON.stringify(before.settings)) target.history.push(before);
        if (screen === "crop-view") store.update(target.id, markCropChecked);
        store.commit(target.id).then(render, (error) => {
          console.warn("Could not store the changes", error);
          if (target.history.at(-1) === before) target.history.pop();
          render();
          notify("Couldn't save to this device, so the change was undone. Free up some space, then try again.");
          queue.run();
        });
      }
    };
  };

  const cropPage = drafting("crop-view", crop);
  const enhancePage = drafting("enhance-view", enhance);

  const signaturePage: Page = {
    screen: "signature-view",
    enter: () => {
      const photo = current();
      review.hide();
      if (photo) signature.open(photo);
    },
    exit: signature.close
  };

  function openSignature() {
    if (current()) nav.open(signaturePage, "signature-discard");
  }

  function openCensor(fromSave = false) {
    const wanted = current();
    if (!wanted) return;
    let mounted: Awaited<ReturnType<typeof mountCensorEditor>> | null = null;
    let compare: ReturnType<typeof attachCompare> | null = null;
    let closed = false;
    const mount = async () => {
      const host = $("censor-view");
      host.innerHTML = OPENING_CENSOR;
      const cancel = host.querySelector("button")!;
      cancel.addEventListener("click", () => nav.back());
      cancel.focus({ preventScroll: true });
      if (photoState(wanted) === "pending") host.querySelector("[role=status]")!.textContent = FINISHING;
      const photo = await whenReady(wanted.id, () => closed);
      if (closed) return;
      if (!photo) return void nav.back();
      try {
        const editor = await mountCensorEditor(host, {
          image: photo.output,
          initial: censorOf(photo),
          requireMask: censorNeedsReview(photo),
          onCancel: () => nav.back(),
          onSave: async (edit) => {
            if (closed || opened?.id !== photo.id) return;
            let before: Photo | undefined;
            const saving = save(photo.id, (current) => {
              if (!sameCrop(current, photo) || photoState(current) !== "ready") throw new Error("Crop changed. Reopen Censor.");
              before = current;
              return { censor: edit ? { ...edit, key: photo.renderedKey, geometry: current.geometry, scene: current.censor?.scene } : null, censorReview: false };
            });
            if (!before && !await saving) throw new Error("Couldn't save the hidden areas. Try again.");
            const forget = before && remember(before);
            void saving.then((stored) => { if (!stored) forget?.(); });
            if (!closed) nav.back();
          }
        });
        if (closed) return editor.destroy();
        mounted = editor;
        if (document.activeElement === document.body) host.querySelector<HTMLElement>('[data-action="cancel"]')!.focus({ preventScroll: true });
        const surface = host.querySelector<HTMLElement>(".zoom")!;
        attachZoom(surface, { editing: true });
        compare = attachCompare(host.querySelector<HTMLButtonElement>("[data-compare]")!, surface, () => safeImage(photo));
        if (censorNeedsReview(photo) || fromSave && !censorOf(photo)) host.querySelector<HTMLButtonElement>('[data-action="find"]')?.click();
      } catch (error) {
        if (closed) return;
        notify(`Couldn't open Censor. Try again. (${errorText(error)})`);
        nav.back();
      }
    };
    nav.open({
      screen: "censor-view",
      enter: () => {
        review.hide();
        void mount();
      },
      exit: () => {
        closed = true;
        mounted?.destroy();
        compare?.destroy();
        $("censor-view").replaceChildren();
      }
    });
  }

  async function extract(picked?: Quad[]) {
    if (!opened || extracting) return;
    const id = opened.id;
    extracting = true;
    try {
      const count = await extractPrints(id, picked);
      if (opened?.id === id && nav.screen() === "crop-view") {
        commit();
        await nav.back();
        if (select(id)) render();
      }
      notify(`${count} prints cropped into separate photos. The original is kept.`);
    } catch (error) {
      notify(errorText(error));
    } finally {
      extracting = false;
    }
  }

  $("done").addEventListener("click", nav.back);
  $("previous").addEventListener("click", () => step(-1));
  $("next").addEventListener("click", () => step(1));
  $("mode-crop").addEventListener("click", () => nav.open(cropPage, "crop-done"));
  for (const id of ["set-corners", "check-crop"]) $(id).addEventListener("click", () => nav.open(cropPage, "crop-done"));
  const morePage: Page = { sheet: sheet("more-sheet") };
  $("mode-more").addEventListener("click", () => nav.open(morePage));
  const fromMore = (id: string, run: () => void) => $(id).addEventListener("click", async () => {
    await nav.back();
    run();
  });
  fromMore("mode-enhance", () => nav.open(enhancePage, "enhance-done"));
  fromMore("mode-ink", openSignature);
  $("mode-censor").addEventListener("click", () => openCensor());
  $("mode-save").addEventListener("click", saveSheet.open);
  for (const id of ["crop-done", "enhance-done"]) $(id).addEventListener("click", () => {
    commit();
    nav.back();
  });
  for (const id of ["crop-cancel", "enhance-cancel", "signature-discard"]) $(id).addEventListener("click", nav.back);
  const keepFocus = () => { if ($("undo").hidden && nav.screen() === "review-view") $("done").focus(); };
  $("undo").addEventListener("click", async () => {
    const target = opened;
    const previous = target?.history.pop();
    if (!target || !previous) return;
    if (!await save(target.id, store.goingBack(previous))) target.history.push(previous);
    render();
    keepFocus();
  });
  const revert = async () => {
    const target = opened;
    if (!target || !await save(target.id, store.goingBack(target.initial))) return;
    target.history = [];
    render();
    keepFocus();
  };
  for (const id of ["cancel", "history-revert"]) fromMore(id, revert);
  fromMore("history-undo", () => $("undo").click());
  for (const id of ["retry", "crop-retry", "enhance-retry"]) $(id).addEventListener("click", () => opened && save(opened.id, () => ({})));
  $("skipped-retry").addEventListener("click", () => opened && save(opened.id, () => ({ renderedKey: "", analyses: {}, skipped: [] })));
  $("skipped-dismiss").addEventListener("click", () => opened && save(opened.id, () => ({ skipped: [] })));
  $("review-censor").addEventListener("click", () => openCensor());
  const remove = () => {
    const id = opened?.id;
    if (!id) return;
    confirmDelete("Delete this photo?", () => {
      store.remove(id).catch((error) => notify(`Couldn't delete the photo. Try again. (${errorText(error)})`));
    });
  };
  fromMore("delete", remove);
  $("broken-delete").addEventListener("click", remove);

  store.subscribe(render);
  queue.subscribe(render);
  onCleaning(render);

  const checkCrop = (id: string) => {
    open(id);
    if (opened?.id === id) nav.open(cropPage, "crop-done");
  };

  return { open, checkCrop };
}
