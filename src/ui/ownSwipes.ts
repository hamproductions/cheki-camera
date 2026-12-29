/**
 * For places where swipes belong to the app and nothing scrolls. Otherwise Chrome on Android goes on playing a quick
 * swipe for about a second after the finger left, and swallows every tap in that time, wherever it lands on the page.
 * Chrome only reports moves that are too long for a tap. Safari has neither this fault nor that threshold, so there a
 * tap with a little drift would be lost instead.
 */
export function ownSwipes(element: HTMLElement) {
  if (!/Chrome/.test(navigator.userAgent)) return;
  element.addEventListener("touchmove", (event) => { if (event.cancelable) event.preventDefault(); }, { passive: false });
}
