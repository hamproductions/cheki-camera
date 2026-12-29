import { queue } from "../queue";
import { store } from "../store";
import { Photo, photoState } from "../types";
import { notify } from "./dom";
import { explain } from "./errors";

export const FINISHING = "Finishing this photo first…";

/** The photo once its print is made. The tap that needs it counts right away and waits here. Null when there will be no print. */
export const whenReady = (id: string, over: () => boolean) => new Promise<Photo & { output: Blob } | null>((resolve) => {
  let stop = () => {};
  const look = () => {
    const photo = store.get(id), state = photo && photoState(photo);
    if (state === "pending" && !over()) return;
    stop();
    if (over() || !photo) return resolve(null);
    if (state === "ready") return resolve(photo as Photo & { output: Blob });
    notify(state === "error" ? explain(photo.error) : "No print found. Set the corners first.");
    resolve(null);
  };
  stop = store.subscribe(look);
  void queue.run();
  look();
});
