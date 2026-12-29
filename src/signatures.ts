import { engine } from "./engine/client";
import { store } from "./store";
import { Photo, photoState, signatureKey, signatureOf } from "./types";

type Printed = Photo & { output: Blob };

const needsInk = (photo: Photo | undefined): photo is Printed =>
  !!photo?.output && photoState(photo) === "ready" && photo.settings.format === "cheki" && photo.inkChecked !== signatureKey(photo.settings) && !signatureOf(photo);

const searches = new Map<string, Promise<void>>();
/** Photos whose search broke down or could not be stored. It is tried again when the person comes back or is online again. */
const unstored = new Set<string>();

/** Whether the signature of this photo still has to be looked for. */
export const inkDue = (photo: Photo | undefined): photo is Printed => needsInk(photo) && !unstored.has(photo.id);

const searchAgain = () => { if (!document.hidden) unstored.clear(); };
addEventListener("online", searchAgain);
document.addEventListener("visibilitychange", searchAgain);

/** Before a print is saved its signature has to be known, or the file would miss the ink's shine. */
export async function ensureInk(id: string) {
  if (inkDue(store.get(id))) await findInk(id);
}

/** One search per photo at a time, shared by everyone who waits for it. It never fails: a print can be saved without. */
export function findInk(id: string) {
  const running = searches.get(id) ?? searchInk(id).catch((error) => {
    unstored.add(id);
    console.warn("Could not find or store the signature", error);
  }).finally(() => searches.delete(id));
  searches.set(id, running);
  return running;
}

async function searchInk(id: string) {
  const photo = store.get(id);
  if (!needsInk(photo)) return;
  const found = await engine.signature(photo.output, photo.settings.photoOnly ? null : photo.photoWindow);
  await store.keep(id, (current) => current.renderedKey !== photo.renderedKey || !needsInk(current)
    ? {}
    : { inkChecked: signatureKey(current.settings), ...(found && { signature: { key: current.renderedKey, blob: found.blob } }) });
}
