import { attention } from "./attention";
import { engine } from "./engine/client";
import { EngineStopped } from "./engine/errors";
import { store } from "./store";
import type { Photo } from "./types";

const TILE_SIDE = 240, SCREEN_SIDE = 1600, SOURCE_SIDE = 3200;
/** Screen pictures weigh a few hundred kilobytes each. */
const KEPT_SCREENS = 40;
/** Pictures to set corners on are larger, so only those of the last photos stay. */
const KEPT_SOURCES = 2;

type Kind = "screen" | "source";
const kept: Record<Kind, Map<Blob, Blob>> = { screen: new Map(), source: new Map() };
const broken = new WeakSet<Blob>();
/** Not tried again by itself: unreadable, or the worker broke down over it. */
const givenUp = new WeakSet<Blob>();
const wanted: Record<Kind, Blob | null> = { screen: null, source: null };
const listeners = new Set<() => void>();
let drawing = false;

function keep(kind: Kind, original: Blob, picture: Blob) {
  const pictures = kept[kind];
  pictures.set(original, picture);
  for (const old of pictures.keys()) if (pictures.size > (kind === "screen" ? KEPT_SCREENS : KEPT_SOURCES)) pictures.delete(old);
}

const blank = (photo: Photo) => !photo.thumb.size && !givenUp.has(photo.original);

type Task = { original: Blob; id?: string; kind: Kind };

/** The open photo first, then the tiles that are still empty, oldest first, as the gallery shows them. */
function nextTask(): Task | null {
  for (const kind of ["screen", "source"] as const) {
    const original = wanted[kind];
    if (original && !kept[kind].has(original) && !givenUp.has(original)) return { original, kind, id: store.all().find((photo) => photo.original === original && blank(photo))?.id };
  }
  const photo = store.all().find(blank);
  return photo ? { original: photo.original, id: photo.id, kind: "screen" } : null;
}

async function draw() {
  if (drawing) return;
  drawing = true;
  try {
    for (let task = nextTask(); task; task = nextTask()) {
      const { original, id, kind } = task;
      try {
        const [picture, tile] = await engine.look(original, [kind === "screen" ? SCREEN_SIDE : SOURCE_SIDE, ...(id ? [TILE_SIDE] : [])]);
        keep(kind, original, picture);
        /** Several prints cut from one photo share its original. */
        if (tile) for (const photo of store.all()) if (photo.original === original && !photo.thumb.size) store.note(photo.id, { thumb: tile });
      } catch (error) {
        console.warn("Could not open this photo", error);
        givenUp.add(original);
        if (!(error instanceof EngineStopped)) broken.add(original);
      }
      listeners.forEach((listener) => listener());
    }
  } finally {
    drawing = false;
  }
}

/** Small pictures of photos that have no print yet. They are drawn outside the page, which never opens a photo at full size. */
export const looks = {
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  /** Ends when this photo was opened once, here or for its print. False when it can't be read. */
  read: (id: string) => new Promise<boolean>((resolve) => {
    const stop: (() => void)[] = [];
    const look = () => {
      const photo = store.get(id);
      if (photo && !photo.thumb.size && !givenUp.has(photo.original)) return;
      stop.forEach((end) => end());
      resolve(!photo || !broken.has(photo.original));
    };
    stop.push(looks.subscribe(look), store.subscribe(look));
    look();
  }),
  /** The best picture there is by now. A better one is ordered and announced to the listeners. */
  of: ({ original, thumb, output, quick }: Photo, kind: Kind = "screen") => {
    if (wanted[kind] !== original) {
      wanted[kind] = original;
      if (!kept[kind].has(original)) void draw();
    }
    const picture = kept[kind].get(original) ?? kept.screen.get(original);
    /** The tile of a finished print shows the print, not the photo it was cut from. */
    return picture ?? (givenUp.has(original) ? original : thumb.size && !output && !quick ? thumb : null);
  },
  isBroken: ({ original }: Photo) => broken.has(original),
  /** Every picture still in use, whose address has to stay valid. */
  blobs: () => [...kept.screen.values(), ...kept.source.values()]
};

store.subscribe(() => { if (!drawing && store.all().some(blank)) void draw(); });
attention.subscribe(() => {
  if (attention.viewed()) return;
  wanted.screen = wanted.source = null;
  kept.source.clear();
});
