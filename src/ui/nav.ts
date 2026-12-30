import { $ } from "./dom";

export type Tab = "camera" | "gallery";
export type Page = {
  screen?: string;
  sheet?: HTMLDialogElement;
  hideTabs?: boolean;
  enter?: () => void;
  resume?: () => void;
  exit?: () => void;
};

type Entry = { page: Page; opener: HTMLElement | null };

const stack: Entry[] = [];
const listeners = new Set<(tab: Tab) => void>();
let tab: Tab = "camera";
let returned: (() => void)[] = [];

const screen = () => [...stack].reverse().find(({ page }) => page.screen)?.page.screen ?? `${tab}-view`;

function render() {
  const shown = screen();
  const top = stack.at(-1)?.page;
  for (const { page } of stack) if (page.sheet?.open && page !== top) page.sheet.close();
  document.querySelectorAll<HTMLElement>(".screen").forEach((element) => { element.hidden = element.id !== shown; });
  $("tabbar").hidden = tab === "camera" || stack.some(({ page }) => page.screen || page.hideTabs);
  document.querySelectorAll<HTMLElement>("[data-tab]").forEach((button) => {
    if (button.dataset.tab === tab) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  if (top?.sheet && !top.sheet.open) top.sheet.showModal();
}

export const nav = {
  screen,
  subscribe: (listener: (tab: Tab) => void) => { listeners.add(listener); },
  show: (next: Tab) => {
    if (stack.length) return;
    const pressed = document.activeElement;
    tab = next;
    render();
    listeners.forEach((listener) => listener(tab));
    /** The camera page hides the button that led to it. The way back takes the focus. */
    if (next === "camera" && pressed && pressed !== document.body) $($("review").hidden ? "review-empty" : "review").focus({ preventScroll: true });
  },
  open: (page: Page, focus?: string) => {
    if (stack.some((entry) => entry.page === page)) return;
    stack.push({ page, opener: document.activeElement as HTMLElement | null });
    history.pushState({ depth: stack.length }, "");
    render();
    page.enter?.();
    if (focus) $(focus).focus({ preventScroll: true });
  },
  back: () => new Promise<void>((resolve) => {
    if (!stack.length) return resolve();
    returned.push(resolve);
    if (returned.length === 1) history.back();
  })
};

history.replaceState({ depth: 0 }, "");

window.addEventListener("popstate", (event) => {
  const depth: number = event.state?.depth ?? 0;
  if (depth > stack.length) return history.go(stack.length - depth);
  let opener: HTMLElement | null = null;
  while (stack.length > depth) {
    const entry = stack.pop()!;
    entry.page.sheet?.close();
    entry.page.exit?.();
    opener = entry.opener;
  }
  render();
  stack.at(-1)?.page.resume?.();
  if (opener?.isConnected) opener.focus({ preventScroll: true });
  returned.forEach((resolve) => resolve());
  returned = [];
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !stack.length) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) nav.back();
}, true);

document.querySelectorAll<HTMLElement>("[data-tab]").forEach((button) => button.addEventListener("click", () => nav.show(button.dataset.tab as Tab)));
