import { queue } from "../queue";
import { store } from "../store";
import { $, errorText } from "./dom";
import { explain } from "./errors";
import { nav } from "./nav";

export function loadPhotos() {
  const load = async () => {
    try {
      await store.load();
      delete document.body.dataset.loadError;
      $("gallery-error").hidden = true;
      queue.run();
    } catch (error) {
      console.warn("Could not open saved photos", error);
      document.body.dataset.loadError = "";
      $("gallery-error").hidden = false;
      $("gallery-error-cause").textContent = explain(errorText(error));
      nav.show("gallery");
    }
  };
  $("gallery-retry").addEventListener("click", load);
  load();
}
