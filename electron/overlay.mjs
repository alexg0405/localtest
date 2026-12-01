// The overlay's look and place, as plain functions (electron/main.mjs applies them to the window).

export const OPACITY = { min: 0.3, max: 1 };

/**
 * The overlay's look after a change from the page: how see-through it is, whether it's pinned on top of other
 * windows, and whether clicks pass through it to the window underneath. Anything that isn't a sensible value is ignored.
 */
export function changeLook(look, change) {
  const next = { ...look };
  if (typeof change?.opacity === 'number' && Number.isFinite(change.opacity)) next.opacity = Math.round(Math.min(OPACITY.max, Math.max(OPACITY.min, change.opacity)) * 100) / 100;
  if (typeof change?.pinned === 'boolean') next.pinned = change.pinned;
  if (typeof change?.clickThrough === 'boolean') next.clickThrough = change.clickThrough;
  return next;
}

/** Where the overlay goes on a screen's work area: where you last left it, if it still fits, or else its top right. */
export function placeOverlay(saved, area) {
  const fits = saved && saved.x >= area.x && saved.y >= area.y && saved.x + saved.width <= area.x + area.width && saved.y + saved.height <= area.y + area.height;
  if (fits) return saved;
  const width = 420, height = Math.min(720, area.height - 40);
  return { x: area.x + area.width - width - 20, y: area.y + 20, width, height };
}
