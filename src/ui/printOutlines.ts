import type { Quad } from "../imaging/geometry";

const SVG = "http://www.w3.org/2000/svg";
const BADGE_PX = 14;

const element = (name: string, attributes: Record<string, string>) => {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
};

export function createPrintOutlines(host: SVGGElement, onToggle: (print: Quad) => void) {
  let prints: Quad[] = [];
  let selected: (print: Quad) => boolean = () => false;
  const printAt = (target: EventTarget | null) => prints[Number((target as Element | null)?.closest<SVGGElement>(".print")?.dataset.print ?? -1)];

  host.addEventListener("click", (event) => {
    const print = printAt(event.target);
    if (print) onToggle(print);
  });
  host.addEventListener("keydown", (event) => {
    const print = printAt(event.target);
    if (!print || event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onToggle(print);
  });

  const draw = () => {
    const matrix = host.ownerSVGElement?.getScreenCTM();
    const scale = (matrix && Math.hypot(matrix.a, matrix.b)) || 1;
    const upright = matrix ? -Math.atan2(matrix.b, matrix.a) * 180 / Math.PI : 0;
    prints.forEach((print, index) => {
      const group = host.children[index] as SVGGElement;
      const [polygon, badge] = group.children;
      polygon.setAttribute("points", print.map((p) => `${p.x},${p.y}`).join(" "));
      const x = print.reduce((sum, p) => sum + p.x, 0) / 4;
      const y = print.reduce((sum, p) => sum + p.y, 0) / 4;
      badge.setAttribute("transform", `translate(${x} ${y}) rotate(${upright}) scale(${BADGE_PX / 12 / scale})`);
      group.setAttribute("aria-pressed", String(selected(print)));
    });
  };

  return {
    draw,
    show: (next: Quad[], isSelected: (print: Quad) => boolean) => {
      prints = next;
      selected = isSelected;
      while (host.children.length > next.length) host.lastElementChild!.remove();
      while (host.children.length < next.length) {
        const index = host.children.length;
        const group = element("g", { class: "print", role: "button", tabindex: "0", "aria-label": `Print ${index + 1}`, "data-print": String(index) });
        const badge = element("g", { class: "print-badge" });
        badge.append(element("circle", { r: "12" }), element("path", { d: "M-5 0l3.5 3.5L5.5-4" }));
        group.append(element("polygon", {}), badge);
        host.append(group);
      }
      draw();
    }
  };
}
