import { isPrivate } from "../storable";
import { store } from "../store";
import { photoState } from "../types";
import { needsCropCheck } from "./cropCheck";
import { $, errorText, notify } from "./dom";
import { nav, Page } from "./nav";
import { saveMany } from "./saveManySheet";
import { setUpGalleryColumns } from "./galleryColumns";
import { confirmDelete } from "./sheets";
import { createPhotoList } from "./strip";

export function createGallery(onOpen: (id: string) => void, onCheckCrop: (id: string) => void) {
  let selected: Set<string> | null = null;

  const toggle = (id: string) => {
    if (!selected!.delete(id)) selected!.add(id);
    list.refresh(id);
    chrome();
  };

  const list = createPhotoList($("photos-grid"), (id) => selected ? toggle(id) : onOpen(id), (button, id) => {
    if (selected) button.setAttribute("aria-pressed", String(selected.has(id)));
    else button.removeAttribute("aria-pressed");
    flagCrop(button.parentElement!, id);
  });

  function flagCrop(item: HTMLElement, id: string) {
    const photo = store.get(id);
    const needed = !!photo && needsCropCheck(photo);
    let notice = item.querySelector<HTMLButtonElement>(".photo-notice");
    item.toggleAttribute("data-notice", needed);
    if (!needed) return notice?.remove();
    if (!notice) {
      notice = document.createElement("button");
      notice.type = "button";
      notice.className = "photo-notice";
      notice.innerHTML = "<span>Edges filled</span><strong>Check crop</strong>";
      notice.addEventListener("click", () => onCheckCrop(id));
      item.append(notice);
    }
    notice.classList.toggle("invisible", !!selected);
  }

  const chosen = () => store.all().filter((photo) => selected?.has(photo.id));

  const allSelected = () => !!store.all().length && chosen().length === store.all().length;

  const chrome = () => {
    const count = chosen().length;
    $("gallery-title").textContent = selected ? `${count} selected` : "Gallery";
    $("select").hidden = !!selected || !store.all().length;
    $("gallery-settings").hidden = !!selected;
    $("select-all").textContent = allSelected() ? "Deselect all" : "Select all";
    $("select-cancel").hidden = $("select-all").hidden = $("select-bar").hidden = !selected;
    $("gallery-empty").hidden = !!store.all().length;
    $("photos-grid").hidden = !store.all().length;
    $("private-banner").hidden = !isPrivate() || !!selected || !store.all().length;
    $<HTMLButtonElement>("select-save").disabled = !chosen().some((photo) => photoState(photo) === "ready");
    $<HTMLButtonElement>("select-delete").disabled = !count;
  };

  function render() {
    list.render();
    chrome();
  }

  const selecting: Page = {
    hideTabs: true,
    enter: () => { selected = new Set(); render(); },
    exit: () => { selected = null; render(); }
  };

  $("select").addEventListener("click", () => nav.open(selecting, "select-cancel"));
  $("select-cancel").addEventListener("click", nav.back);
  $("select-all").addEventListener("click", () => {
    selected = new Set(allSelected() ? [] : store.all().map((photo) => photo.id));
    render();
  });
  $("select-save").addEventListener("click", async () => {
    const ids = chosen().map((photo) => photo.id);
    await nav.back();
    saveMany(ids);
  });
  $("select-delete").addEventListener("click", () => {
    const ids = chosen().map((photo) => photo.id);
    confirmDelete(ids.length === 1 ? "Delete this photo?" : `Delete ${ids.length} photos?`, async () => {
      try {
        for (const id of ids) await store.remove(id);
        await nav.back();
      } catch (error) {
        notify(`Couldn't delete: ${errorText(error)}`);
      }
    });
  });
  $("private-save").addEventListener("click", () => saveMany(store.all().map((photo) => photo.id)));
  $("empty-camera").addEventListener("click", () => nav.show("camera"));

  let newest = "";
  nav.subscribe((tab) => {
    const latest = store.all().at(-1)?.id ?? "";
    if (tab !== "gallery" || latest === newest) return;
    newest = latest;
    const body = $("gallery-body");
    body.scrollTop = body.scrollHeight;
  });

  store.subscribe(chrome);
  chrome();
  setUpGalleryColumns();

  return { reveal: (id: string) => list.reveal(id, true) };
}
