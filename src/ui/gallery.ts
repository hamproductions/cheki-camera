import { exportZip } from "../exporting";
import { store } from "../store";
import { photoState } from "../types";
import { $, errorText, notify } from "./dom";
import { nav, Page } from "./nav";
import { setUpGalleryColumns } from "./galleryColumns";
import { confirmDelete } from "./sheets";
import { createPhotoList } from "./strip";

export function createGallery(onOpen: (id: string) => void) {
  let selected: Set<string> | null = null;

  const toggle = (id: string) => {
    if (!selected!.delete(id)) selected!.add(id);
    render();
  };

  const list = createPhotoList($("photos-grid"), (id) => selected ? toggle(id) : onOpen(id), (button, id) => {
    if (selected) button.setAttribute("aria-pressed", String(selected.has(id)));
    else button.removeAttribute("aria-pressed");
  });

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
    $<HTMLButtonElement>("select-zip").disabled = !chosen().some((photo) => photoState(photo) === "ready");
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
  $("select-zip").addEventListener("click", () => exportZip(chosen()));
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
  $("empty-camera").addEventListener("click", () => nav.show("camera"));

  store.subscribe(chrome);
  chrome();
  setUpGalleryColumns();
}
