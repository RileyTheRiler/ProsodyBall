// Edge-fade cue for horizontally scrolling toolbars.
//
// The session toolbar (.hud-secondary) scrolls sideways on phones and in landscape, with
// its scrollbar hidden — so nothing told you there were more buttons (Menu, How to Play,
// the camera mirror) past the edge. This marks each edge that has more content beyond it
// with a `more-left` / `more-right` class; index.html fades that edge with a mask.

// Within this many px of an edge counts as "at" it: absorbs sub-pixel scroll positions
// and the last button's partial pixel.
const EDGE_SLACK_PX = 2;

export function scrollEdges(scrollLeft, clientWidth, scrollWidth) {
  const maxScroll = Math.max(0, scrollWidth - clientWidth);
  if (maxScroll <= EDGE_SLACK_PX) return { left: false, right: false };
  // RTL layouts report negative scrollLeft; the cue only needs the distance from each end.
  const fromStart = Math.abs(scrollLeft);
  return {
    left: fromStart > EDGE_SLACK_PX,
    right: fromStart < maxScroll - EDGE_SLACK_PX,
  };
}

export function attachScrollCue(el) {
  if (!el) return () => {};
  const update = () => {
    const { left, right } = scrollEdges(el.scrollLeft, el.clientWidth, el.scrollWidth);
    el.classList.toggle('more-left', left);
    el.classList.toggle('more-right', right);
  };
  el.addEventListener('scroll', update, { passive: true });
  // Buttons appear when a session starts (an ancestor class flips them from display:none,
  // which no mutation on the bar itself reports) and the bar re-wraps on resize/rotation, so
  // watch the size of the bar and of every button in it.
  const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
  resizeObserver?.observe(el);
  for (const child of el.children) resizeObserver?.observe(child);
  const mutationObserver = typeof MutationObserver === 'function'
    ? new MutationObserver(() => requestAnimationFrame(update))
    : null;
  mutationObserver?.observe(el, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'class', 'style'] });
  window.addEventListener('resize', update);
  update();
  return () => {
    el.removeEventListener('scroll', update);
    resizeObserver?.disconnect();
    mutationObserver?.disconnect();
    window.removeEventListener('resize', update);
  };
}
