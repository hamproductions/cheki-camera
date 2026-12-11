const TOAST_MS = 6000;

export const $ = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;

let toastTimer = 0;

const hide = (toast: HTMLElement) => {
  if (toast.matches(":popover-open")) toast.hidePopover();
};

export function notify(message: string) {
  const toast = $("toast");
  toast.textContent = message;
  hide(toast);
  toast.showPopover();
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => hide(toast), TOAST_MS);
}

export const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

const urls = new Map<Blob, string>();

export function urlFor(blob: Blob) {
  let url = urls.get(blob);
  if (!url) {
    url = URL.createObjectURL(blob);
    urls.set(blob, url);
  }
  return url;
}

export function pruneUrls(live: Set<Blob>) {
  urls.forEach((url, blob) => {
    if (live.has(blob)) return;
    URL.revokeObjectURL(url);
    urls.delete(blob);
  });
}

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
