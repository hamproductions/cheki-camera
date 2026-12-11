const overflows = (group: Element) => Array.from(group.children).some((button) => {
  const range = document.createRange();
  range.selectNodeContents(button);
  const style = getComputedStyle(button);
  return range.getBoundingClientRect().width > button.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) + 0.5;
});

export function fitSegments() {
  let frame = 0;
  const fit = () => {
    frame = 0;
    document.querySelectorAll<HTMLElement>(".segmented").forEach((group) => {
      if (!group.offsetParent) return;
      group.classList.remove("segmented-tight", "segmented-loose");
      if (overflows(group)) group.classList.add("segmented-tight");
      if (overflows(group)) group.classList.add("segmented-loose");
    });
  };
  const schedule = () => { frame ||= requestAnimationFrame(fit); };
  new MutationObserver(schedule).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["hidden"] });
  window.addEventListener("resize", schedule);
  schedule();
}
