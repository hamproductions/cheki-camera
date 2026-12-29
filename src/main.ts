import { safeBlobs } from "./safeBase";
import { setUpOffline } from "./offline";
import { addPhotos } from "./adding";
import { looks } from "./looks";
import { store } from "./store";
import { bindCameraControls } from "./ui/cameraControls";
import { createCameraView } from "./ui/cameraView";
import { $, notify, pruneUrls } from "./ui/dom";
import { createEditor } from "./ui/editor";
import { catchAll } from "./ui/errors";
import { fitSegments } from "./ui/fitSegments";
import { setUpLicenses } from "./ui/licenses";
import { loadPhotos } from "./ui/loadPhotos";
import { setUpUnsaved } from "./ui/unsaved";
import { createGallery } from "./ui/gallery";
import { nav, Page } from "./ui/nav";
import { setUpSaveMany } from "./ui/saveManySheet";
import { setUpViewport } from "./ui/viewport";
import { setupSettings } from "./ui/settings";
import { watchLatest, watchProgress } from "./ui/strip";

catchAll();
setUpViewport();
setupSettings();
setUpLicenses();
setUpUnsaved();

const camera = createCameraView();
bindCameraControls(camera);

const editor = createEditor((id) => gallery.reveal(id));
const gallery = createGallery(editor.open, editor.checkCrop);
watchLatest();
watchProgress();

nav.subscribe((tab) => tab === "camera" ? camera.resume() : camera.pause());
nav.show("camera");
for (const id of ["review", "review-empty"]) $(id).addEventListener("click", () => {
  nav.show("gallery");
  document.querySelector<HTMLElement>('[data-tab="gallery"]')?.focus();
});

const settings: Page = {
  screen: "settings-view",
  enter: camera.pause,
  exit: () => { if (nav.screen() === "camera-view") camera.resume(); }
};
document.querySelectorAll("[data-settings]").forEach((button) => button.addEventListener("click", () => nav.open(settings, "settings-back")));
$("settings-back").addEventListener("click", nav.back);

for (const files of ["import", "empty-import"].map((id) => $<HTMLInputElement>(id))) files.addEventListener("change", async () => {
  const selected = Array.from(files.files ?? []);
  files.value = "";
  if (!selected.length) return;
  nav.show("gallery");
  let shown = false;
  const onIds = ([first]: string[]) => {
    if (!shown && nav.screen() === "gallery-view") gallery.showNew(first);
    shown = true;
  };
  const failed = await addPhotos(selected, { format: camera.format(), onIds });
  if (failed.some((shot) => shot.full)) notify("Storage is full. Delete some photos or free up space, then try again.");
  else if (failed.some((shot) => shot.unstored === "refused")) notify("This browser can't save photos. Open the app in a different browser.");
  else if (failed.length && failed.every((shot) => shot.unstored)) notify(`Couldn't save ${failed.length} of ${selected.length} photos. Try again.`);
  else if (failed.length) notify(`Couldn't import ${failed.length} of ${selected.length} photos. Use JPEG or PNG.`);
});

store.subscribe(() => pruneUrls(new Set(store.all().flatMap((p) => [p.original, p.quick, p.thumb, p.output, p.plain, p.signature?.blob, p.censor?.mask].filter((blob): blob is Blob => !!blob)).concat(safeBlobs(store.all()), looks.blobs()))));

loadPhotos();
fitSegments();
setUpSaveMany();
setUpOffline();
