import { Language, translate } from "./translate";

const ATTRIBUTES = ["aria-label", "title", "alt", "placeholder"];
const SKIP = "script, style, [translate='no']";

type Written = { source: string; shown: string };

export function localizeDom(root: HTMLElement, initial: Language) {
  let language = initial;
  const texts = new WeakMap<Node, Written>();
  const attributes = new WeakMap<Element, Map<string, Written>>();

  const next = (previous: Written | undefined, value: string): Written => {
    const source = previous?.shown === value ? previous.source : value;
    return { source, shown: translate(source, language) };
  };

  const text = (node: Node) => {
    if (node.parentElement?.closest(SKIP)) return;
    const value = node.nodeValue ?? "";
    const written = next(texts.get(node), value);
    texts.set(node, written);
    if (written.shown !== value) node.nodeValue = written.shown;
  };

  const attribute = (element: Element, name: string) => {
    const value = element.getAttribute(name);
    if (value === null || element.closest(SKIP)) return;
    const known = attributes.get(element) ?? new Map<string, Written>();
    const written = next(known.get(name), value);
    attributes.set(element, known.set(name, written));
    if (written.shown !== value) element.setAttribute(name, written.shown);
  };

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) return text(node);
    if (!(node instanceof Element)) return;
    for (const name of ATTRIBUTES) attribute(node, name);
    node.childNodes.forEach(walk);
  };

  new MutationObserver((records) => {
    for (const { type, target, attributeName, addedNodes } of records) {
      if (type === "characterData") text(target);
      else if (type === "attributes") attribute(target as Element, attributeName!);
      else addedNodes.forEach(walk);
    }
  }).observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRIBUTES });
  walk(root);

  return (selected: Language) => {
    language = selected;
    walk(root);
  };
}
