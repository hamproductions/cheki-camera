import { queue } from "../queue";
import { Photo, photoState } from "../types";

const megabytes = (bytes: number) => (bytes / 1e6).toFixed(0);

export const downloadText = ({ done, total }: { done: number; total: number | null }) =>
  total ? `Downloading models ${megabytes(done)} of ${megabytes(total)} MB` : `Downloading models ${megabytes(done)} MB`;

export function renderStage(element: HTMLElement, photo: Photo, note?: string) {
  element.hidden = photoState(photo) !== "pending";
  if (element.hidden) return;
  const [label, detail] = element.querySelectorAll("p");
  const progress = queue.progress();
  const active = progress?.photoId === photo.id ? progress : null;
  const download = active?.download;
  label.textContent = download ? downloadText({ done: download.loaded, total: download.total }) : active?.phase ?? "Waiting to process";
  detail.textContent = note ?? (progress && progress.total > 1 ? `Processed ${progress.done} of ${progress.total}` : "");
  element.querySelector("progress")!.value = download?.total ? download.loaded / download.total : active?.fraction ?? 0;
}
