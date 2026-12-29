import { engine } from "../engine/client";
import { store } from "../store";
import { Photo, photoState } from "../types";
import { errorText, notify } from "./dom";

const building = new Set<string>();

export function ensurePlain({ id }: Photo) {
  const photo = store.get(id);
  if (!photo?.output || photo.plain || photoState(photo) !== "ready" || building.has(id)) return;
  building.add(id);
  const { original, settings, analyses, renderedKey } = photo;
  engine.process({ id, original, settings: { ...settings, enhance: false }, formatChosen: true, analyses }, () => {})
    .then(({ plain }) => store.update(id, (current) => current.renderedKey === renderedKey ? { plain } : {}))
    .catch((error) => notify(`Couldn't load the before photo. Try again. (${errorText(error)})`))
    .finally(() => building.delete(id));
}
