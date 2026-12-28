import { $ } from "./dom";
import { nav } from "./nav";

export function sheet(id: string) {
  const element = $<HTMLDialogElement>(id);
  element.addEventListener("click", (event) => {
    if (event.target === element || (event.target as Element).closest("[data-close]")) nav.back();
  });
  element.addEventListener("cancel", (event) => {
    event.preventDefault();
    nav.back();
  });
  return element;
}
