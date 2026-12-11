const spread = ({ touches }: TouchEvent) => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);

export function onPinch(element: HTMLElement, onRatio: (ratio: number) => void, onEnd = () => {}) {
  let distance = 0;
  element.addEventListener("touchstart", (event) => { distance = event.touches.length === 2 ? spread(event) : 0; }, { passive: true });
  element.addEventListener("touchmove", (event) => {
    if (event.touches.length !== 2 || !distance) return;
    event.preventDefault();
    const next = spread(event);
    onRatio(next / distance);
    distance = next;
  }, { passive: false });
  for (const type of ["touchend", "touchcancel"]) element.addEventListener(type, () => {
    if (!distance) return;
    distance = 0;
    onEnd();
  });
  element.addEventListener("wheel", (event) => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    onRatio(Math.exp(-event.deltaY * 0.01));
  }, { passive: false });
}
